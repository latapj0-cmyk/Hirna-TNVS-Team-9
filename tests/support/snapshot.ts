// Everything a rollback could fail to restore, as key/value rows.
export const SNAPSHOT = `
  with acl as (
    select 'function ' || p.oid::regprocedure::text as key, concat(p.prosecdef, p.provolatile, p.proconfig::text, ' ',
        md5(replace(p.prosrc, chr(13), '')), ' ', (select string_agg(coalesce(r.rolname, 'PUBLIC') || ':' || a.privilege_type, ',' order by coalesce(r.rolname, 'PUBLIC'), a.privilege_type)
        from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a left join pg_roles r on r.oid = a.grantee)) as value
      from pg_proc p where p.pronamespace = 'public'::regnamespace
        and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
    union all
    select 'relation ' || c.relname, concat(c.relrowsecurity, ' ', (select string_agg(coalesce(r.rolname, 'PUBLIC') || ':' || a.privilege_type, ',' order by coalesce(r.rolname, 'PUBLIC'), a.privilege_type)
        from aclexplode(c.relacl) a left join pg_roles r on r.oid = a.grantee))
      from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'S')
    union all
    select 'column grant ' || c.relname || '.' || a.attname, string_agg(coalesce(r.rolname, 'PUBLIC') || ':' || x.privilege_type, ',' order by coalesce(r.rolname, 'PUBLIC'), x.privilege_type)
      from pg_attribute a join pg_class c on c.oid = a.attrelid cross join lateral aclexplode(a.attacl) x
      left join pg_roles r on r.oid = x.grantee where c.relnamespace = 'public'::regnamespace group by c.relname, a.attname
    union all
    select 'column ' || table_name || '.' || column_name, concat(udt_name, ' ', is_nullable, ' ', column_default)
      from information_schema.columns where table_schema = 'public'
    union all
    select 'policy ' || tablename || ' / ' || policyname, concat(cmd, roles::text, qual, with_check) from pg_policies where schemaname = 'public'
    union all
    select 'constraint ' || conrelid::regclass::text || ' / ' || conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace and conrelid <> 0 and contype <> 'n' -- NOT NULL is in the column rows
    union all
    select 'index ' || indexname, indexdef from pg_indexes where schemaname = 'public'
    union all
    select 'trigger ' || tgrelid::regclass::text || ' / ' || tgname, pg_get_triggerdef(oid) from pg_trigger where not tgisinternal
    union all
    select 'default privileges ' || defaclobjtype::text, (select string_agg(x, ',' order by x) from unnest(defaclacl::text[]) x) from pg_default_acl
    union all
    select 'type ' || typname, typtype::text from pg_type where typnamespace = 'public'::regnamespace and typtype = 'e'
  ) select key, value from acl`

/** Differences left after a rollback: objects that were altered or lost, and objects that stayed behind. */
export function difference(before: Map<string, string>, after: Map<string, string>) {
  return {
    changed: [...before.keys()].filter((key) => after.get(key) !== before.get(key)).sort(),
    left: [...after.keys()].filter((key) => !before.has(key)).sort(),
  }
}
export const MAINTENANCE_NOT_RESTORED = ['column vehicles.last_service_odometer_km', 'column vehicles.service_interval_km']
