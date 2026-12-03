-- Restores direct administrator writes and removes the three functions.
-- NOT restored: the 5000 / 0 column defaults, the NOT NULL constraints, and any zero odometer that was
-- changed to unknown (none on the project when inspected). New columns and their data stay.
begin;

revoke insert, update on public.vehicles from authenticated; -- also clears the column grants
grant insert, update on public.vehicles to authenticated;
grant insert, update, delete on public.vehicle_maintenance_records to authenticated;
drop function public.record_vehicle_maintenance(uuid,text,text,timestamptz,numeric,text,numeric,text);
drop function public.verify_maintenance_record(uuid,text,text);
drop function public.set_vehicle_service_config(uuid,numeric,numeric,timestamptz,text);

commit;
