-- Read-only manifest of a Team 9 database. Run with: psql -X -qAt -v ON_ERROR_STOP=1 -f verify.sql
-- Used on the source (during backup) and on the restored copy; the two outputs are compared line by line.
-- Prints counts, hashes and non-personal booking facts only. Lines starting "info|" are not compared.
begin transaction read only;
set local search_path = public;
set local timezone = 'UTC';
set local datestyle = 'ISO, MDY';
set local extra_float_digits = 1;

-- 1. Structure, grants and policies.
with ns as (select 'public'::regnamespace as n), items(kind, item) as (
  select 'column', format('%s.%s %s notnull=%s default=%s generated=%s', c.relname, a.attname, format_type(a.atttypid,a.atttypmod), a.attnotnull, pg_get_expr(d.adbin,d.adrelid), a.attgenerated)
    from pg_class c join ns on c.relnamespace=ns.n join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
    left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum where c.relkind='r'
  union all select 'constraint', c.relname||' '||k.conname||' '||pg_get_constraintdef(k.oid)||' validated='||k.convalidated::text from pg_constraint k join pg_class c on c.oid=k.conrelid join ns on c.relnamespace=ns.n where k.contype<>'n'
  union all select 'index', pg_get_indexdef(i.indexrelid)||' valid='||i.indisvalid::text from pg_index i join pg_class c on c.oid=i.indrelid join ns on c.relnamespace=ns.n
  union all select 'function', p.oid::regprocedure::text||' owner='||p.proowner::regrole::text||' def='||md5(replace(pg_get_functiondef(p.oid), chr(13), '')) from pg_proc p join ns on p.pronamespace=ns.n
  union all select 'trigger', pg_get_triggerdef(t.oid)||' enabled='||t.tgenabled::text from pg_trigger t join pg_class c on c.oid=t.tgrelid where not t.tgisinternal and c.relnamespace in ('public'::regnamespace, 'auth'::regnamespace)
  union all select 'policy', format('%s.%s %s %s %s %s using=%s check=%s', schemaname, tablename, policyname, permissive, cmd, roles::text, qual, with_check) from pg_policies where schemaname in ('public','auth','storage')
  union all select 'rls', c.relname||' '||c.relrowsecurity::text||' '||c.relforcerowsecurity::text||' owner='||c.relowner::regrole::text from pg_class c join ns on c.relnamespace=ns.n where c.relkind='r'
  union all select 'table_grant', c.relname||' '||coalesce(g.grantee::regrole::text,'')||' '||g.privilege_type from pg_class c join ns on c.relnamespace=ns.n, aclexplode(c.relacl) g where c.relkind in ('r','v','m','S')
  union all select 'column_grant', a.attrelid::regclass::text||'.'||a.attname||' '||g.grantee::regrole::text||' '||g.privilege_type from pg_attribute a join pg_class c on c.oid=a.attrelid join ns on c.relnamespace=ns.n, aclexplode(a.attacl) g
  union all select 'function_grant', p.oid::regprocedure::text||' '||g.grantee::regrole::text||' '||g.privilege_type from pg_proc p join ns on p.pronamespace=ns.n, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) g
  union all select 'schema_grant', g.grantee::regrole::text||' '||g.privilege_type from pg_namespace s, aclexplode(s.nspacl) g where s.nspname='public'
  union all select 'default_grant', d.defaclrole::regrole::text||' '||d.defaclobjtype::text||' '||g.grantee::regrole::text||' '||g.privilege_type from pg_default_acl d, aclexplode(d.defaclacl) g where d.defaclnamespace='public'::regnamespace
  union all select 'enum', t.typname||' '||string_agg(e.enumlabel, ',' order by e.enumsortorder) from pg_type t join pg_enum e on e.enumtypid=t.oid where t.typnamespace='public'::regnamespace group by t.typname
  union all select 'relation', c.relkind::text||' '||c.relname from pg_class c join ns on c.relnamespace=ns.n where c.relkind in ('r','v','m','S','f','p')
)
select 'schema|' || kind || '|' || count(*) || '|' || md5(string_agg(item, E'\n' order by item collate "C"))
from items group by kind order by kind collate "C";

-- 2. Rows of every public table: count and content hash.
select format($q$select 'rows|public.%s|' || count(*) || '|' || coalesce(md5(string_agg(to_jsonb(t)::text, E'\n' order by to_jsonb(t)::text collate "C")), '-') from public.%I t$q$, relname, relname)
from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','p') order by relname collate "C" \gexec

-- 3. Sequences (none at the time of writing).
select 'sequence|' || sequencename || '|' || coalesce(last_value::text, '-') from pg_sequences where schemaname = 'public' order by sequencename;

-- 4. Accounts. Sessions and refresh tokens are deliberately not part of the backup.
select 'rows|auth.users|' || count(*) || '|' || coalesce(md5(string_agg(concat_ws('~', id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, banned_until, deleted_at), E'\n' order by id)), '-') from auth.users;
select 'rows|auth.identities|' || count(*) || '|' || coalesce(md5(string_agg(concat_ws('~', id, user_id, provider, provider_id, identity_data), E'\n' order by id)), '-') from auth.identities;
-- Anything here other than 0 is NOT covered by this backup method.
select 'uncovered|auth.mfa_factors|' || count(*) from auth.mfa_factors;
select 'uncovered|auth.sso_providers|' || count(*) from auth.sso_providers;
select format($q$select 'uncovered|%s|' || count(*) from %s$q$, t, t)
from unnest(array['storage.buckets','storage.objects','vault.secrets']) t where to_regclass(t) is not null \gexec

-- 5. Digital bookings and money.
select 'booking|' || left(b.id::text, 8) || '|' || b.payment_method || '|' || b.status || '|' || coalesce(b.quoted_fare::text, '-')
  || '|trips=' || (select count(*) from public.trips t where t.booking_id = b.id)
from public.bookings b where b.payment_method <> 'cash' order by b.id;
select 'money|wallets|' || count(*) || '|earned=' || coalesce(sum(earned_payout_balance), 0) || '|load=' || coalesce(sum(prepaid_load_balance), 0) from public.driver_wallets;
select 'money|ledger|' || count(*) || '|amount=' || coalesce(sum(amount), 0) from public.wallet_transactions;
select 'money|settlements|' || count(*) || '|gross=' || coalesce(sum(gross_fare), 0) from public.trip_settlements;

-- 6. Extensions must exist; versions are information only.
select 'extension|' || extname from pg_extension order by extname;
select 'info|extension|' || extname || ' ' || extversion from pg_extension order by extname;
select 'info|server|' || current_setting('server_version');
select 'info|event_trigger|' || evtname from pg_event_trigger order by evtname;
select 'info|publication|' || pubname from pg_publication order by pubname;
commit;
