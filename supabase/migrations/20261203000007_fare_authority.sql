-- Purpose: one server-side answer to "what is this trip's fare", with audited adjustments and meter readings.
-- NOT YET APPLIED: requires owner approval. Requires 000003. No payment-provider dependency.
-- Fare: latest authorised adjustment; otherwise the source configured for the service type in
-- fare_source_rules: the booking's quoted fare, or the VERIFIED meter amount. This is the boundary for fare
-- calculation: no tariff, minimum, tolerance or percentage is defined here.
-- On its own this does not change settlement: the old function still takes a fare until 000008.
-- Rollback: supabase/rollback/20261203000007_fare_authority_rollback.sql
begin;

do $$ begin
  if not (exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'drivers manage admin'))
  then raise exception 'Apply 20261203000003 first'; end if;
end $$;

-- Where each category's fare comes from. Changed only by a reviewed migration or the database owner.
-- A category without a row has no final fare, so nothing settles for it.
create table public.fare_source_rules (
  service_type public.service_type primary key,
  fare_source text not null check (fare_source in ('booking_quote', 'verified_meter'))
);
insert into public.fare_source_rules (service_type, fare_source) values
  ('city_ride', 'booking_quote'), ('airport_transfer', 'booking_quote'), ('intercity', 'booking_quote'),
  ('parcel_delivery', 'booking_quote'), ('metered_taxi', 'verified_meter');
alter table public.fare_source_rules enable row level security;
create policy "fare source rules staff read" on public.fare_source_rules for select to authenticated
  using (public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[]));
revoke all on public.fare_source_rules from anon, authenticated;
grant select on public.fare_source_rules to authenticated;

-- Append-only history of authorised fare changes. The newest row for a trip is in force.
create table public.trip_fare_adjustments (
  id bigint generated always as identity primary key,
  trip_id uuid not null references public.trips(id),
  previous_fare numeric(12,2) not null,
  adjusted_fare numeric(12,2) not null check (adjusted_fare >= 0),
  reason text not null check (trim(reason) <> ''),
  adjusted_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now()
);
create index trip_fare_adjustments_trip_idx on public.trip_fare_adjustments (trip_id, id desc);

-- Meter readings, entered by hand with evidence. Rows are never edited except to mark verification.
create table public.trip_meter_readings (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id),
  meter_start_reading numeric(12,2) not null check (meter_start_reading >= 0),
  meter_end_reading numeric(12,2) not null check (meter_end_reading >= meter_start_reading),
  final_metered_amount numeric(12,2) not null check (final_metered_amount >= 0),
  currency char(3) not null default 'PHP' check (currency = 'PHP'),
  reading_taken_at timestamptz not null,
  entry_method text not null default 'manual' check (entry_method = 'manual'),
  evidence_reference text not null check (trim(evidence_reference) <> ''),
  recorded_by uuid not null references public.profiles(id),
  recorded_at timestamptz not null default now(),
  verified_by uuid references public.profiles(id),
  verified_at timestamptz,
  check ((verified_by is null) = (verified_at is null)),
  check (verified_by is null or verified_by <> recorded_by)
);
create index trip_meter_readings_trip_idx on public.trip_meter_readings (trip_id);
create unique index trip_meter_readings_one_verified_idx on public.trip_meter_readings (trip_id) where verified_at is not null;

alter table public.trip_fare_adjustments enable row level security;
alter table public.trip_meter_readings enable row level security;
create policy "fare adjustments admin auditor read" on public.trip_fare_adjustments for select to authenticated
  using (public.has_team9_role(array['administrator','fleet_auditor']::public.team9_role[]));
create policy "meter readings staff read" on public.trip_meter_readings for select to authenticated
  using (public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[]));
revoke all on public.trip_fare_adjustments, public.trip_meter_readings from anon, authenticated;
revoke all on sequence public.trip_fare_adjustments_id_seq from anon, authenticated;
grant select on public.trip_fare_adjustments, public.trip_meter_readings to authenticated;

-- Internal. Null means the fare is not final yet (metered trip without a verified reading).
create function public.trip_authoritative_fare(p_trip_id uuid)
returns numeric language sql stable security definer set search_path = public, pg_temp
as $$
  select coalesce(
    (select a.adjusted_fare from public.trip_fare_adjustments a where a.trip_id = t.id order by a.id desc limit 1),
    case r.fare_source
      when 'verified_meter'
        then (select m.final_metered_amount from public.trip_meter_readings m where m.trip_id = t.id and m.verified_at is not null)
      when 'booking_quote' then b.quoted_fare end)
  from public.trips t join public.bookings b on b.id = t.booking_id
  left join public.fare_source_rules r on r.service_type = b.service_type
  where t.id = p_trip_id;
$$;

create function public.adjust_trip_fare(p_trip_id uuid, p_adjusted_fare numeric, p_reason text)
returns bigint language plpgsql security definer set search_path = public, pg_temp
as $$
declare t public.trips%rowtype; v_previous numeric(12,2); v_id bigint;
begin
  if not public.has_team9_role(array['administrator']::public.team9_role[]) then
    raise exception 'Not authorized to adjust fares';
  end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'A reason is required'; end if;
  if p_adjusted_fare is null or p_adjusted_fare < 0 or p_adjusted_fare <> round(p_adjusted_fare, 2) then
    raise exception 'Invalid fare';
  end if;
  select * into t from public.trips where id = p_trip_id for update;
  if not found then raise exception 'Trip not found'; end if;
  -- A completed trip may still be corrected until it is settled.
  if t.status in ('cancelled', 'no_show') then raise exception 'Cannot adjust the fare of a cancelled trip'; end if;
  if exists (select 1 from public.trip_settlements where trip_id = p_trip_id) then
    raise exception 'Cannot adjust the fare of a settled trip';
  end if;
  v_previous := public.trip_authoritative_fare(p_trip_id);
  if v_previous is null then raise exception 'Verify the meter reading before adjusting this fare'; end if;

  insert into public.trip_fare_adjustments(trip_id, previous_fare, adjusted_fare, reason, adjusted_by)
  values (p_trip_id, v_previous, p_adjusted_fare, p_reason, auth.uid()) returning id into v_id;
  insert into public.activity_logs(actor_id, action, entity_type, entity_id, description, metadata)
  values (auth.uid(), 'trip.fare_adjusted', 'trip', p_trip_id, 'Trip fare adjusted before settlement',
    jsonb_build_object('previous_fare', v_previous, 'adjusted_fare', p_adjusted_fare, 'reason', p_reason));
  return v_id;
end;
$$;

create function public.record_meter_reading(
  p_trip_id uuid, p_start_reading numeric, p_end_reading numeric, p_amount numeric,
  p_reading_taken_at timestamptz, p_evidence_reference text
) returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare t public.trips%rowtype; v_id uuid;
begin
  if not public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]) then
    raise exception 'Not authorized to record meter readings';
  end if;
  if coalesce(trim(p_evidence_reference), '') = '' then raise exception 'An evidence reference is required'; end if;
  if p_reading_taken_at is null or p_reading_taken_at > now() then raise exception 'Invalid reading time'; end if;
  if p_amount is null or p_amount <> round(p_amount, 2) then raise exception 'Invalid amount'; end if;
  select * into t from public.trips where id = p_trip_id for update;
  if not found then raise exception 'Trip not found'; end if;
  if not exists (select 1 from public.bookings b join public.fare_source_rules r on r.service_type = b.service_type
      where b.id = t.booking_id and r.fare_source = 'verified_meter') then
    raise exception 'Meter readings apply to metered taxi trips only';
  end if;
  if t.status not in ('passenger_onboard', 'in_progress', 'completed') then raise exception 'Trip has no ride to meter'; end if;
  if exists (select 1 from public.trip_meter_readings where trip_id = p_trip_id and verified_at is not null) then
    raise exception 'A verified reading exists; use a fare adjustment';
  end if;

  select id into v_id from public.trip_meter_readings
    where trip_id = p_trip_id and meter_start_reading = p_start_reading and meter_end_reading = p_end_reading
      and final_metered_amount = p_amount and evidence_reference = p_evidence_reference;
  if found then return v_id; end if; -- repeated request

  insert into public.trip_meter_readings(trip_id, meter_start_reading, meter_end_reading, final_metered_amount,
    reading_taken_at, evidence_reference, recorded_by)
  values (p_trip_id, p_start_reading, p_end_reading, p_amount, p_reading_taken_at, p_evidence_reference, auth.uid())
  returning id into v_id;
  insert into public.activity_logs(actor_id, action, entity_type, entity_id, description, metadata)
  values (auth.uid(), 'trip.meter_recorded', 'trip', p_trip_id, 'Meter reading recorded by hand',
    jsonb_build_object('reading_id', v_id, 'amount', p_amount, 'evidence', p_evidence_reference));
  return v_id;
end;
$$;

-- A second person confirms the entry against the evidence.
create function public.verify_meter_reading(p_reading_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare m public.trip_meter_readings%rowtype;
begin
  if not public.has_team9_role(array['administrator']::public.team9_role[]) then
    raise exception 'Not authorized to verify meter readings';
  end if;
  select * into m from public.trip_meter_readings where id = p_reading_id;
  if not found then raise exception 'Reading not found'; end if;
  perform 1 from public.trips where id = m.trip_id for update;
  select * into m from public.trip_meter_readings where id = p_reading_id;
  if m.verified_at is not null then return; end if; -- repeated request
  if m.recorded_by = auth.uid() then raise exception 'The recorder cannot verify their own reading'; end if;
  if exists (select 1 from public.trip_meter_readings where trip_id = m.trip_id and verified_at is not null) then
    raise exception 'Another reading is already verified for this trip';
  end if;
  update public.trip_meter_readings set verified_by = auth.uid(), verified_at = now() where id = p_reading_id;
  insert into public.activity_logs(actor_id, action, entity_type, entity_id, description, metadata)
  values (auth.uid(), 'trip.meter_verified', 'trip', m.trip_id, 'Meter reading verified',
    jsonb_build_object('reading_id', p_reading_id, 'amount', m.final_metered_amount));
end;
$$;

-- The simulator creates bookings with a caller-chosen fare, so a dispatcher could use it to pick one.
create or replace function public.simulate_team10_booking(
  p_service_type public.service_type, p_pickup_label text, p_dropoff_label text,
  p_payment_method public.payment_method, p_quoted_fare numeric
) returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_booking_id uuid; v_ext_id text;
begin
  if not public.has_team9_role(array['administrator']::public.team9_role[]) then
    raise exception 'Not authorized to simulate bookings';
  end if;
  v_ext_id := 'T10-SIM-' || substr(gen_random_uuid()::text, 1, 12);
  insert into public.bookings (team10_booking_id, service_type, pickup_label, dropoff_label,
    passenger_reference, payment_method, quoted_fare, status)
  values (v_ext_id, p_service_type, p_pickup_label, p_dropoff_label,
    'PASSENGER-' || substr(gen_random_uuid()::text, 1, 6), p_payment_method, p_quoted_fare, 'new')
  returning id into v_booking_id;
  insert into public.integration_logs (direction, source_team, target_team, event_type, idempotency_key, external_reference, status, payload)
  values ('inbound', 'team10', 'team9', 'booking.created', 'sim-' || v_ext_id, v_ext_id, 'received',
    jsonb_build_object('booking_id', v_booking_id, 'service_type', p_service_type, 'quoted_fare', p_quoted_fare, 'simulated', true));
  return v_booking_id;
end;
$$;

revoke execute on function
  public.trip_authoritative_fare(uuid),
  public.adjust_trip_fare(uuid,numeric,text),
  public.record_meter_reading(uuid,numeric,numeric,numeric,timestamptz,text),
  public.verify_meter_reading(uuid)
from public, anon, authenticated;
grant execute on function
  public.adjust_trip_fare(uuid,numeric,text),
  public.record_meter_reading(uuid,numeric,numeric,numeric,timestamptz,text),
  public.verify_meter_reading(uuid)
to authenticated;

commit;
