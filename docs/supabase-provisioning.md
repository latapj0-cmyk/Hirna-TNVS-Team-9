# Supabase setup and account provisioning

For the person who administers the Hirna Team 9 Supabase project. Run all SQL in the Supabase
Dashboard SQL Editor. Never put the service-role or secret key in this repository or in a `VITE_` variable.

## 1. Disable public registration

Dashboard → Authentication → Sign In / Providers → turn **off** "Allow new users to sign up" → Save.
Leave the Email provider **on**, or password sign-in stops working.

Verify from the project folder (read-only):

```
npm run test:live
```

## 2. Apply migrations

`schema.sql` is the baseline and must already be applied. **No migration in `supabase/migrations/` has been
applied to the current project, and none may be without the owner's approval.** Read
[pre-deployment-review.md](pre-deployment-review.md) first: it gives the order, the conditions and the rollbacks.

A new project built from this repository runs all of them once, in file-name order. Re-running `schema.sql`
restores old triggers, policies and function definitions, so apply the migrations again afterwards.

## 3. Audit existing accounts

Anyone who registered while signup was open may hold a role they chose themselves.

```sql
select p.email, p.role, p.is_active, p.created_at, u.email_confirmed_at, u.last_sign_in_at,
       u.raw_user_meta_data->>'role' as role_requested_at_signup
from public.profiles p
join auth.users u on u.id = p.id
order by (p.role = 'administrator') desc, p.created_at;
```

Every administrator and every active account must be someone you know. Deactivate any that is not:

```sql
update public.profiles set is_active = false where email = 'unknown@example.com';
```

Then ban or delete the user under Authentication → Users. Check `activity_logs` for actions by that account.

## 4. Bootstrap the first administrator

There is deliberately no screen or API in the app for this.

1. Dashboard → Authentication → Users → **Add user** → enter email and a strong password, with
   "Auto Confirm User" ticked.
2. The trigger creates an **inactive** `operational_dispatcher` profile.
3. Promote exactly that account:

```sql
update public.profiles
set role = 'administrator', is_active = true, full_name = 'Full Name'
where email = 'admin@example.com'
returning id, email, role, is_active;
```

It must return exactly one row.

## 5. Provision other staff

Add the user as in step 4, then:

```sql
update public.profiles
set role = 'store_keeper',   -- operational_dispatcher | store_keeper | fleet_auditor
    is_active = true
where email = 'staff@example.com';
```

## 6. Check table privileges

RLS policies only apply after a table privilege is granted, and `schema.sql` grants none itself.

```sql
select table_name, string_agg(privilege_type, ', ' order by privilege_type)
from information_schema.role_table_grants
where table_schema = 'public' and grantee = 'authenticated'
group by table_name
order by table_name;
```

If tables are missing, signed-in users see "permission denied". Add the grants in a new migration,
only for the operations the RLS policies are meant to allow.

## 7. Configure maintenance intervals

The dashboard shows "Insufficient data" until the values are verified. This needs migration 000006. Then an
administrator records them through `set_vehicle_service_config`, `verify_maintenance_record` and
`record_vehicle_maintenance`, each with the evidence relied on (for example a job order number). These
functions check the signed-in user, so they are called from the app with an administrator session, not from
the SQL Editor. The app has no screen for them yet.
