-- Restores the simulator and removes the fare functions. Roll back 000009 and 000008 first.
-- NOT restored: trip_fare_adjustments and trip_meter_readings stay with their data.
begin;

do $$ begin
  if to_regprocedure('public.settle_trip_if_ready(uuid)') is not null
  then raise exception 'Roll back 20261203000008 first'; end if;
end $$;

create or replace function public.simulate_team10_booking(
  p_service_type public.service_type,
  p_pickup_label text,
  p_dropoff_label text,
  p_payment_method public.payment_method,
  p_quoted_fare numeric
)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_booking_id uuid;
  v_ext_id text;
begin
  if not public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]) then
    raise exception 'Not authorized to simulate bookings';
  end if;

  v_ext_id := 'T10-LIVE-' || to_char(now(), 'HH24MISS') || '-' || substr(gen_random_uuid()::text, 1, 4);

  insert into public.bookings (
    team10_booking_id, service_type, pickup_label, dropoff_label,
    passenger_reference, payment_method, quoted_fare, status
  )
  values (
    v_ext_id, p_service_type, p_pickup_label, p_dropoff_label,
    'PASSENGER-' || substr(gen_random_uuid()::text, 1, 6), p_payment_method, p_quoted_fare, 'new'
  )
  returning id into v_booking_id;

  insert into public.integration_logs (
    direction, source_team, target_team, event_type, idempotency_key, external_reference, status, payload
  )
  values (
    'inbound', 'team10', 'team9', 'booking.created',
    'sim-' || v_ext_id, v_ext_id, 'received',
    jsonb_build_object('booking_id', v_booking_id, 'service_type', p_service_type, 'quoted_fare', p_quoted_fare, 'simulated', true)
  );

  return v_booking_id;
end;
$$;

drop function public.adjust_trip_fare(uuid,numeric,text);
drop function public.record_meter_reading(uuid,numeric,numeric,numeric,timestamptz,text);
drop function public.verify_meter_reading(uuid);
drop function public.trip_authoritative_fare(uuid);
drop table public.fare_source_rules; -- configuration seeded by this migration

commit;
