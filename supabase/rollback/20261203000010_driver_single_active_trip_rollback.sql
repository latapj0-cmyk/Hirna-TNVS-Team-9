-- Exact: removes the index. Drivers can again be given more than one open trip.
begin;
drop index public.trips_one_active_per_driver_idx;
commit;
