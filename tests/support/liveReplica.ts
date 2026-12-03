// A local stand-in for the live project: Supabase stubs, schema.sql, the observed live differences and the
// migrations in deployment order. Shared by the PGlite tests and the multi-connection concurrency tests.
import { readFileSync } from 'node:fs'

export const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

const SUPABASE_STUB = `
  create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable
    as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  -- Default privileges observed on the live project.
  alter default privileges for role postgres in schema public grant all on tables to authenticated;
  alter default privileges for role postgres in schema public grant truncate, references, trigger, maintain on tables to anon, service_role;
  alter default privileges for role postgres in schema public grant select, usage on sequences to authenticated;
`

// The three maintenance rows observed on the live project (same descriptions and readings).
const LIVE_MAINTENANCE = `
  insert into public.vehicle_maintenance_records (vehicle_id, service_type, performed_at, odometer_km, next_service_due_km, notes)
  select v.id, '5,000 km Preventive Maintenance & Oil Change', '2026-11-07T21:02:35Z', x.km, x.due, 'Synthetic 5W-30 oil & filter replaced'
  from (values ('VH-0001', 25000, 30000), ('VH-0002', 40500, 45500), ('VH-0003', 15000, 20000)) x(code, km, due)
  join public.vehicles v on v.vehicle_code = x.code;
  update public.vehicles v set last_service_odometer_km = r.odometer_km
    from public.vehicle_maintenance_records r where r.vehicle_id = v.id;
`

// Owner-only helper: a fresh compliant driver, vehicle, wallet and booking.
// Loading the helpers after the migrations also lifts the 000011 digital pause, so the payment lifecycle
// can be exercised as it will run once Team 10 is connected. digitalPause.test.ts covers the pause itself.
const TEST_HELPERS = `
  do $$ begin
    if to_regclass('public.dispatch_payment_pauses') is not null then delete from public.dispatch_payment_pauses; end if;
  end $$;
  create function public.test_new_booking(p_payment public.payment_method, p_fare numeric,
    p_service public.service_type default 'city_ride')
  returns table (booking_id uuid, external_id text, driver_id uuid, vehicle_id uuid) language plpgsql as $$
  declare s text := substr(gen_random_uuid()::text, 1, 8); b uuid; d uuid; v uuid;
  begin
    insert into public.drivers (driver_code, first_name, last_name, license_valid_until, status)
      values ('D-' || s, 'Test', 'Driver', current_date + 365, 'qualified') returning id into d;
    insert into public.driver_documents (driver_id, document_type, document_number, valid_until, is_verified)
      select d, x, s, current_date + 365, true
      from unnest(array['ltfrb_driver_accreditation','nbi_clearance','drug_test']::public.document_type[]) x;
    insert into public.driver_wallets (driver_id, earned_payout_balance, prepaid_load_balance) values (d, 0, 500);
    insert into public.vehicles (vehicle_code, make, model, plate_number, vehicle_class, service_tier, seating_capacity, ownership_type, current_odometer_km)
      values ('V-' || s, 'Toyota', 'Vios', 'P-' || s, 'Sedan', 'City Ride', 4, 'operator_owned', 1000) returning id into v;
    insert into public.vehicle_documents (vehicle_id, document_type, document_number, valid_until, is_verified)
      select v, x, s, current_date + 365, true
      from unnest(array['lto_or','lto_cr','mvir','pami_ctpl','ltfrb_pa_cpc']::public.document_type[]) x;
    insert into public.bookings (team10_booking_id, service_type, pickup_label, dropoff_label, payment_method, quoted_fare)
      values ('T10-' || s, p_service, 'Cubao, Quezon City', 'Ortigas, Pasig City', p_payment, p_fare) returning id into b;
    return query select b, 'T10-' || s, d, v;
  end $$;
  revoke all on function public.test_new_booking(public.payment_method, numeric, public.service_type) from public, anon, authenticated, service_role;
`

export const MIGRATIONS = {
  digitalPause: '20261203000011_pause_digital_dispatch',
  provisioning: '20261203000001_secure_profile_provisioning',
  maintenanceBaseline: '20261203000002_vehicle_maintenance_tracking',
  authorization: '20261203000003_authorization_hardening',
  driverLimit: '20261203000010_driver_single_active_trip',
  vehicleState: '20261203000004_vehicle_state_integrity',
  inventory: '20261203000005_inventory_integrity',
  maintenance: '20261203000006_maintenance_integrity',
  fares: '20261203000007_fare_authority',
  completion: '20261203000008_trip_completion_and_settlement',
  digitalPayments: '20261203000009_digital_payment_confirmation',
} as const

export const migration = (name: string) => read(`../../supabase/migrations/${name}.sql`)
export const rollback = (name: string) => read(`../../supabase/rollback/${name}_rollback.sql`)

/** SQL for the live project as it was inspected, before any pending migration. */
export const liveState = () => [SUPABASE_STUB, read('../../schema.sql'), read('../fixtures/live-delta-2026-12-03.sql'), LIVE_MAINTENANCE]

export const testHelpers = TEST_HELPERS

export const ROLES = ['administrator', 'operational_dispatcher', 'store_keeper', 'fleet_auditor'] as const
export type Role = (typeof ROLES)[number]

export const usersSql = () => ROLES.map((role) => `
  insert into auth.users (email) values ('${role}@example.com');
  update public.profiles set role = '${role}', is_active = true where email = '${role}@example.com';`).join('\n')
