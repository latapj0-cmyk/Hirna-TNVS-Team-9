-- How the live project differed from schema.sql when inspected on 2026-12-03 (structure only, no data).
-- Used by tests to reproduce that state. This is not a migration; never run it against a real database.
create or replace function public.handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, email, role, is_active)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)), new.email, 'operational_dispatcher', false)
  on conflict (id) do nothing;
  return new;
end;
$$;

alter table public.vehicles
  add column service_interval_km numeric(10,1) not null default 5000.0,
  add column last_service_odometer_km numeric(12,1) not null default 0,
  add column last_service_at timestamptz;

create table public.vehicle_maintenance_records (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  service_type text not null,
  performed_at timestamptz not null default now(),
  odometer_km numeric(12,1) not null check (odometer_km >= 0),
  next_service_due_km numeric(12,1),
  notes text,
  created_at timestamptz not null default now(),
  check (next_service_due_km is null or next_service_due_km >= odometer_km)
);
create index vehicle_maintenance_records_vehicle_idx on public.vehicle_maintenance_records (vehicle_id, performed_at desc);
alter table public.vehicle_maintenance_records enable row level security;
create policy "maintenance records read staff" on public.vehicle_maintenance_records
  for select to authenticated using (public.current_team9_role() is not null);
create policy "maintenance records manage admin store" on public.vehicle_maintenance_records
  for all to authenticated
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]));
