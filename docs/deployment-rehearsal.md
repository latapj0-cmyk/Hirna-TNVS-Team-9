# Deployment rehearsal checklist (non-production)

For whoever runs the rehearsal. Team 9's project is dedicated; no other team uses its database.
**Not yet run. Nothing here is approved.** For 000011 alone, see [digital-booking-hold.md](digital-booking-hold.md).

## Where results come from

| Environment | State |
|---|---|
| Local PostgreSQL 17.12 (embedded) and PGlite (reports 19.0), with stand-ins for Supabase Auth and roles | Tests pass, including every verification query below in this order |
| Hosted Supabase | **Never tested.** Read-only inspection only |

**Rehearse on a separate copy** (a new project or a branch), because the migrations have never run on hosted
Supabase.

## Before starting

- [ ] Written approval for the rehearsal, naming the target project.
- [ ] The Auth and API logs are exported (see the account activity investigation).
- [ ] A time when nobody is using the project.
- [ ] Re-run the audit: tables, functions, policies and `pg_stat_statements`. Stop if anything new appeared.
- [ ] Choose how files are run (SQL Editor, `psql` or `db push`). Only `db push` records migration history.
      Each file has its own `begin`/`commit`; confirm the chosen tool accepts that.

## 1. Backup

- [ ] Take a dump of schema and data, including `auth` (for example `supabase db dump`, or `pg_dump` with the
      connection string kept out of shell history and the repository).
- [ ] Note the platform backup time, if the plan provides backups.
- [ ] Store it outside the repository. It contains personal data.

## 2. Restore verification

- [ ] Restore into the rehearsal copy.
- [ ] Compare row counts per table, and the counts of functions, policies, indexes and triggers.
- [ ] Sign in with one account per role.
- [ ] Stop if anything differs. A backup that has not been restored does not count.

## 3. Migrations, in this order

Deploy the app build first; it works before and after every step. After each file, run its check (every row
must show `ok = true`), then the manual check. **Stop at the first failure.**

Order: **11, 1, 2, 3, 10, 4, 5, 6, 7, 8, 9.**

000011 goes first because it closes the unconfirmed-payment exposure and changes no existing access. With
`db push`, its later file number needs the out-of-order option; with the SQL Editor it does not matter.

### 000011 digital booking hold

```sql
-- verify 20261203000011_pause_digital_dispatch
select (select count(*) from public.dispatch_payment_pauses where lifted_at is null) = 3
  and (select count(*) = 2 from pg_trigger where tgname in ('trips_refuse_held_digital', 'settlements_refuse_unconfirmed'))
  and not has_function_privilege('anon', 'public.convert_booking_to_cash(uuid,text,text)', 'execute') as ok;
```

- [ ] Assigning an existing and a new digital booking is refused; a cash one is accepted.
- [ ] Booking and payment rows from before are unchanged.
- [ ] Do not lift the pause during the rehearsal before 8 and 9.

### 000001 secure profile provisioning

```sql
-- verify 20261203000001_secure_profile_provisioning
select proconfig = array['search_path=""'] and not has_function_privilege('authenticated', oid, 'execute') as ok
from pg_proc where oid = 'public.handle_new_auth_user()'::regprocedure;
```

- [ ] Create a test user: the profile is an inactive `operational_dispatcher`. Delete the user.

### 000002 vehicle maintenance baseline

```sql
-- verify 20261203000002_vehicle_maintenance_tracking
select to_regclass('public.vehicle_maintenance_records') is not null as ok;
```

- [ ] The three existing records are unchanged.

### 000003 authorization hardening

```sql
-- verify 20261203000003_authorization_hardening
select not exists (select 1 from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
    and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'truncate')))
  and not has_function_privilege('anon', 'public.driver_is_dispatch_eligible(uuid)', 'execute') as ok;
```

- [ ] Run the role-based access tests (section 5).

### 000010 one open trip per driver

```sql
-- verify 20261203000010_driver_single_active_trip
select to_regclass('public.trips_one_active_per_driver_idx') is not null as ok;
```

- [ ] Assigning a busy driver fails; cancelling frees the driver.

### 000004 vehicle state integrity

```sql
-- verify 20261203000004_vehicle_state_integrity
select not has_function_privilege('authenticated', 'public.release_trip_vehicle(uuid,uuid)', 'execute') as ok;
```

- [ ] Ground a test vehicle on an open trip, cancel the trip: it stays `grounded`.

### 000005 inventory integrity

```sql
-- verify 20261203000005_inventory_integrity
select not has_column_privilege('authenticated', 'public.inventory_items', 'quantity_on_hand', 'update')
  and has_function_privilege('authenticated', 'public.receive_stock(uuid,numeric,uuid,uuid,text)', 'execute') as ok;
```

- [ ] Issue a low-stock part twice: both succeed, one draft order, events queued.

### 000006 maintenance integrity

```sql
-- verify 20261203000006_maintenance_integrity
select not has_table_privilege('authenticated', 'public.vehicle_maintenance_records', 'insert')
  and (select count(*) = 2 from information_schema.columns where table_schema = 'public' and table_name = 'vehicles'
    and column_name in ('service_interval_km', 'last_service_odometer_km') and is_nullable = 'YES') as ok;
```

- [ ] Dashboard shows "Insufficient data" and no errors.
- [ ] Other readers of the two columns accept empty values.

### 000007 fare authority

Apply 7 and 8 in the same window: 7 alone does not stop a caller choosing a fare.

```sql
-- verify 20261203000007_fare_authority
select (select count(*) from public.fare_source_rules) = 5
  and not has_table_privilege('authenticated', 'public.fare_source_rules', 'update') as ok;
```

### 000008 completion and settlement

```sql
-- verify 20261203000008_trip_completion_and_settlement
select not has_function_privilege('authenticated', 'public.complete_trip_and_settle(uuid,numeric,numeric,text)', 'execute')
  and has_function_privilege('authenticated', 'public.complete_trip(uuid,numeric)', 'execute') as ok;
```

- [ ] One cash trip: complete, record cash, settled once; repeat changes nothing.
- [ ] One metered trip: record, verify by a second user, settle.

### 000009 digital payment confirmation

```sql
-- verify 20261203000009_digital_payment_confirmation
select has_function_privilege('service_role', 'public.record_team10_payment_confirmation(text,numeric,text,text,text,timestamptz,uuid,text)', 'execute')
  and not has_function_privilege('authenticated', 'public.record_team10_payment_confirmation(text,numeric,text,text,text,timestamptz,uuid,text)', 'execute') as ok;
```

- [ ] On the rehearsal copy only: one confirmation, then the same one again.
- [ ] **Keep the digital pause** until the real Team 10 path has been tested.

## 4. Integration boundary checks

No partner integration is connected. Run after 3, 6, 8 and the last step.

- [ ] The app signs in and reads as before.
- [ ] Outbox rows still appear in `integration_logs` for settlement and reorder.
- [ ] No partner holds a key, password or table access for this project.
- [ ] Users can still be created from the dashboard.

## 5. Role-based access tests

Through the app or API with a real signed-in session, never as the database owner.

| Check | Admin | Dispatcher | Store keeper | Auditor | Anonymous |
|---|---|---|---|---|---|
| Read drivers, trips, bookings | Yes | Yes | No rows | Yes | Refused |
| Read inventory, suppliers, purchase orders | Yes | No rows | Yes | Yes | Refused |
| Read wallets | Yes | No rows | No rows | No rows | Refused |
| Write drivers, vehicles | Yes | No | No | No | Refused |
| Insert into `trips` or `bookings` directly | No | No | No | No | Refused |
| `assign_booking` (cash) | Yes | Yes | Refused | Refused | Refused |
| `ground_vehicle_with_requisition` | Yes | Refused | Yes | Refused | Refused |
| `adjust_trip_fare`, `verify_meter_reading` (from 7) | Yes | Refused | Refused | Refused | Refused |
| Payment confirmation function (from 9) | Refused | Refused | Refused | Refused | Refused |

## 6. Rollback rehearsal

After the forward run, on the same copy:

- [ ] Roll back in this order: **9, 8, 7, 4, 6, 5, 10, 3, 2, 1, 11**.
- [ ] Compare with the baseline. Expected to remain: new tables and columns from 5 to 9; the maintenance column
      defaults and NOT NULL from 6; any data written meanwhile.
- [ ] 8 refuses while completed trips are unsettled: confirm you see that, then settle or remove the test trips.
- [ ] 5 to 9 cannot simply be re-applied after rollback. Restore the backup for a second forward run.
- [ ] Time the full restore. It is the real recovery path.

## 7. Post-deployment security checks

- [ ] Supabase security and performance advisors: record every finding.
- [ ] Row-level security enabled on every table in `public`, including the new ones.
- [ ] No `public` function executable by `anon` (query `pg_proc` with `has_function_privilege`).
- [ ] Server key only in server secrets; not in the app build or repository.
- [ ] Every holder of a secret or `service_role` key is known; dashboard accounts use multi-factor sign-in.
- [ ] Sign-ups disabled (`npm run test:live` against the target's `.env`).
- [ ] Enable leaked-password protection.

## 8. Exit criteria

Every box ticked, every `ok` true, and the restore timed. Then request approval for the development project
separately. A passed rehearsal is not that approval.
