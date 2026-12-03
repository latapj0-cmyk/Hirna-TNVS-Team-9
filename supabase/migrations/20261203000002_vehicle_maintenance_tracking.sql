-- Baseline: records the maintenance schema that already exists on the live project (inspected 2026-12-03),
-- so a rebuilt database matches it. Every statement is skipped where the object already exists.
-- Its invented defaults and access rules are corrected by migrations 000003 and 000005.
begin;

alter table public.vehicles
  add column if not exists service_interval_km numeric(10,1) not null default 5000.0,
  add column if not exists last_service_odometer_km numeric(12,1) not null default 0,
  add column if not exists last_service_at timestamptz;

create table if not exists public.vehicle_maintenance_records (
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
create index if not exists vehicle_maintenance_records_vehicle_idx
  on public.vehicle_maintenance_records (vehicle_id, performed_at desc);
alter table public.vehicle_maintenance_records enable row level security;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'vehicle_maintenance_records' and cmd = 'SELECT') then
    create policy "maintenance records read staff" on public.vehicle_maintenance_records
      for select to authenticated using (public.current_team9_role() is not null);
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'vehicle_maintenance_records' and cmd = 'ALL') then
    create policy "maintenance records admin manage" on public.vehicle_maintenance_records
      for all to authenticated
      using (public.current_team9_role() = 'administrator')
      with check (public.current_team9_role() = 'administrator');
  end if;
end $$;

commit;
