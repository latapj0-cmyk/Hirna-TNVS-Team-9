-- Purpose: unknown service data is stored as unknown; only verified data may drive milestones.
-- NOT YET APPLIED: requires owner approval. Requires 000002 and 000003. No payment dependency. Deletes no records.
-- Rollback: supabase/rollback/20261203000006_maintenance_integrity_rollback.sql
begin;

do $$ begin
  if not (exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'drivers manage admin')) then raise exception 'Apply 20261203000003 first'; end if;
end $$;

alter table public.vehicles
  alter column service_interval_km drop default,
  alter column service_interval_km drop not null,
  alter column last_service_odometer_km drop default,
  alter column last_service_odometer_km drop not null,
  add column service_config_verified_at timestamptz,
  add column service_config_verified_by uuid references public.profiles(id),
  add column service_config_evidence text;

-- A zero reading with no service date can only have come from the old default.
update public.vehicles set last_service_odometer_km = null
  where last_service_odometer_km = 0 and last_service_at is null;

-- Existing rows keep their original description and start unclassified and unverified.
alter table public.vehicle_maintenance_records
  add column service_category text check (service_category in ('preventive','repair','inspection')),
  add column is_verified boolean not null default false,
  add column verified_at timestamptz,
  add column verified_by uuid references public.profiles(id),
  add column verification_evidence text,
  add column recorded_by uuid references public.profiles(id),
  add constraint maintenance_verified_is_classified check (not is_verified or service_category is not null);

-- Maintenance history and service settings are written only through the functions below.
revoke insert, update, delete on public.vehicle_maintenance_records from authenticated;
revoke insert, update on public.vehicles from authenticated;
grant insert (id, vehicle_code, make, model, model_year, plate_number, vehicle_class, service_tier, seating_capacity,
        ownership_type, status, current_odometer_km, external_fleet_id),
      update (vehicle_code, make, model, model_year, plate_number, vehicle_class, service_tier, seating_capacity,
        ownership_type, status, current_odometer_km, external_fleet_id)
  on public.vehicles to authenticated;

create function public.record_vehicle_maintenance(
  p_vehicle_id uuid, p_category text, p_description text, p_performed_at timestamptz, p_odometer_km numeric,
  p_evidence text, p_next_service_due_km numeric default null, p_notes text default null
) returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_id uuid;
begin
  if not public.has_team9_role(array['administrator']::public.team9_role[]) then
    raise exception 'Not authorized to record maintenance';
  end if;
  if coalesce(trim(p_description), '') = '' or coalesce(trim(p_evidence), '') = '' then
    raise exception 'Description and evidence are required';
  end if;
  if p_performed_at is null or p_performed_at > now() then raise exception 'Invalid service date'; end if;
  insert into public.vehicle_maintenance_records(vehicle_id, service_type, service_category, performed_at, odometer_km,
    next_service_due_km, notes, is_verified, verified_at, verified_by, verification_evidence, recorded_by)
  values (p_vehicle_id, p_description, p_category, p_performed_at, p_odometer_km,
    p_next_service_due_km, p_notes, true, now(), auth.uid(), p_evidence, auth.uid())
  returning id into v_id;
  insert into public.activity_logs(actor_id, action, entity_type, entity_id, description, metadata)
  values (auth.uid(), 'maintenance.recorded', 'vehicle', p_vehicle_id, 'Maintenance record added',
    jsonb_build_object('record_id', v_id, 'category', p_category, 'evidence', p_evidence));
  return v_id;
end;
$$;

create function public.verify_maintenance_record(p_record_id uuid, p_category text, p_evidence text)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_vehicle uuid;
begin
  if not public.has_team9_role(array['administrator']::public.team9_role[]) then
    raise exception 'Not authorized to verify maintenance';
  end if;
  if p_category is null or coalesce(trim(p_evidence), '') = '' then raise exception 'Category and evidence are required'; end if;
  update public.vehicle_maintenance_records
    set service_category = p_category, is_verified = true, verified_at = now(), verified_by = auth.uid(),
        verification_evidence = p_evidence
    where id = p_record_id and not is_verified
    returning vehicle_id into v_vehicle;
  if not found then raise exception 'Record not found or already verified'; end if;
  insert into public.activity_logs(actor_id, action, entity_type, entity_id, description, metadata)
  values (auth.uid(), 'maintenance.verified', 'vehicle', v_vehicle, 'Maintenance record verified',
    jsonb_build_object('record_id', p_record_id, 'category', p_category, 'evidence', p_evidence));
end;
$$;

-- Null means unknown. Every call replaces all three values and records the previous ones.
create function public.set_vehicle_service_config(
  p_vehicle_id uuid, p_interval_km numeric, p_last_service_odometer_km numeric, p_last_service_at timestamptz, p_evidence text
) returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare v public.vehicles%rowtype;
begin
  if not public.has_team9_role(array['administrator']::public.team9_role[]) then
    raise exception 'Not authorized to configure service intervals';
  end if;
  if coalesce(trim(p_evidence), '') = '' then raise exception 'Evidence is required'; end if;
  if p_interval_km <= 0 or p_last_service_odometer_km < 0 then raise exception 'Invalid service values'; end if;
  select * into v from public.vehicles where id = p_vehicle_id for update;
  if not found then raise exception 'Vehicle not found'; end if;
  update public.vehicles set service_interval_km = p_interval_km, last_service_odometer_km = p_last_service_odometer_km,
    last_service_at = p_last_service_at, service_config_verified_at = now(), service_config_verified_by = auth.uid(),
    service_config_evidence = p_evidence
  where id = p_vehicle_id;
  insert into public.activity_logs(actor_id, action, entity_type, entity_id, description, metadata)
  values (auth.uid(), 'vehicle.service_config_set', 'vehicle', p_vehicle_id, 'Service configuration verified',
    jsonb_build_object('previous_interval_km', v.service_interval_km, 'previous_last_km', v.last_service_odometer_km,
      'previous_last_at', v.last_service_at, 'evidence', p_evidence));
end;
$$;

revoke execute on function
  public.record_vehicle_maintenance(uuid,text,text,timestamptz,numeric,text,numeric,text),
  public.verify_maintenance_record(uuid,text,text),
  public.set_vehicle_service_config(uuid,numeric,numeric,timestamptz,text)
from public, anon, authenticated;
grant execute on function
  public.record_vehicle_maintenance(uuid,text,text,timestamptz,numeric,text,numeric,text),
  public.verify_maintenance_record(uuid,text,text),
  public.set_vehicle_service_config(uuid,numeric,numeric,timestamptz,text)
to authenticated;

commit;
