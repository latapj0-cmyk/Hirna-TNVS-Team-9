-- Purpose: a driver holds at most one open trip. A unique index enforces it for every writer, including
-- assignments made at the same moment. A completed trip awaiting payment does not count as open.
-- NOT YET APPLIED: requires owner approval. Requires schema.sql only. No payment dependency.
-- A second assignment fails with SQLSTATE 23505 on trips_one_active_per_driver_idx.
-- Rollback: supabase/rollback/20261203000010_driver_single_active_trip_rollback.sql
begin;

do $$
declare v_count integer;
begin
  select count(*) into v_count from (
    select driver_id from public.trips where status not in ('completed','cancelled','no_show')
    group by driver_id having count(*) > 1) d;
  if v_count > 0 then
    raise exception '% driver(s) already hold more than one open trip; resolve those trips first', v_count;
  end if;
end $$;

create unique index trips_one_active_per_driver_idx on public.trips (driver_id)
  where status not in ('completed','cancelled','no_show');

commit;
