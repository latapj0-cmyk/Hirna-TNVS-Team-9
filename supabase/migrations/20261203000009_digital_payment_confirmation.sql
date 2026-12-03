-- Purpose: accept GCash/card/Maya confirmations from a trusted Team 10 backend, reconcile and settle.
-- NOT YET APPLIED: requires owner approval. Requires 000008.
-- Safe to deploy before Team 10 exists, but unused until it does: only service_role may call it, and
-- nothing here claims that Team 10 is connected.
-- Rollback: supabase/rollback/20261203000009_digital_payment_confirmation_rollback.sql
begin;

do $$ begin
  if to_regprocedure('public.settle_trip_if_ready(uuid)') is null
  then raise exception 'Apply 20261203000008 first'; end if;
end $$;

create table public.booking_payment_confirmations (
  booking_id uuid primary key references public.bookings(id),
  amount numeric(12,2) not null check (amount >= 0),
  currency char(3) not null default 'PHP' check (currency = 'PHP'),
  provider_reference text not null unique check (trim(provider_reference) <> ''),
  confirmed_at timestamptz not null,
  integration_log_id uuid not null references public.integration_logs(id),
  created_at timestamptz not null default now()
);
alter table public.booking_payment_confirmations enable row level security;
create policy "payment confirmations admin read" on public.booking_payment_confirmations
  for select to authenticated using (public.current_team9_role() = 'administrator');
revoke all on public.booking_payment_confirmations from anon, authenticated;
grant select on public.booking_payment_confirmations to authenticated;

create or replace function public.trip_paid_amount(p_trip_id uuid)
returns numeric language sql stable security definer set search_path = public, pg_temp
as $$
  select case when t.payment_method = 'cash'
    then (select c.amount from public.cash_collections c where c.trip_id = t.id)
    else (select p.amount from public.booking_payment_confirmations p where p.booking_id = t.booking_id) end
  from public.trips t where t.id = p_trip_id;
$$;

-- A booking paid before assignment starts its trip as confirmed.
create function public.mark_prepaid_trip()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if new.payment_method <> 'cash'
    and exists (select 1 from public.booking_payment_confirmations where booking_id = new.booking_id) then
    new.payment_status := 'confirmed';
  end if;
  return new;
end;
$$;
create trigger trips_mark_prepaid before insert on public.trips
  for each row execute function public.mark_prepaid_trip();

-- Returns the settlement state. A replay is safe; a different payment for the same booking is refused.
create function public.record_team10_payment_confirmation(
  p_external_booking_id text, p_amount numeric, p_currency text,
  p_provider_reference text, p_idempotency_key text, p_occurred_at timestamptz,
  p_correlation_id uuid default null, p_schema_version text default '1.0'
) returns text language plpgsql security definer set search_path = public, pg_temp
as $$
declare b public.bookings%rowtype; v_trip uuid; v_log uuid; p public.booking_payment_confirmations%rowtype;
begin
  if p_schema_version is distinct from '1.0' then raise exception 'Unsupported schema version'; end if;
  if p_currency is distinct from 'PHP' then raise exception 'Only PHP payments are accepted'; end if;
  if p_amount is null or p_amount < 0 or p_amount <> round(p_amount, 2) then raise exception 'Invalid amount'; end if;
  if coalesce(trim(p_idempotency_key), '') = '' or p_occurred_at is null then
    raise exception 'Idempotency key and time are required';
  end if;
  select * into b from public.bookings where team10_booking_id = p_external_booking_id;
  if not found then raise exception 'Unknown booking'; end if;
  if b.payment_method = 'cash' then raise exception 'This booking is paid in cash'; end if;
  -- Trip before booking, the same order the trip functions use, so the two cannot deadlock.
  select id into v_trip from public.trips where booking_id = b.id for update;
  -- Read again under the lock: the booking may just have been converted to cash.
  select * into b from public.bookings where id = b.id for no key update;
  if b.payment_method = 'cash' then raise exception 'This booking is paid in cash'; end if;
  if v_trip is null then
    select id into v_trip from public.trips where booking_id = b.id;
  end if;

  select * into p from public.booking_payment_confirmations where booking_id = b.id;
  if found then
    if p.amount <> p_amount or p.provider_reference <> p_provider_reference then
      raise exception 'A different payment is already confirmed for this booking';
    end if;
  else
    insert into public.integration_logs(direction, source_team, target_team, event_type, idempotency_key,
      external_reference, schema_version, correlation_id, status, payload, processed_at)
    values ('inbound', 'team10', 'team9', 'payment.confirmed', p_idempotency_key, p_external_booking_id,
      p_schema_version, coalesce(p_correlation_id, gen_random_uuid()), 'succeeded',
      jsonb_build_object('booking_id', b.id, 'amount', p_amount, 'currency', 'PHP',
        'provider_reference', p_provider_reference, 'occurred_at', p_occurred_at), now())
    returning id into v_log;
    insert into public.booking_payment_confirmations(booking_id, amount, provider_reference, confirmed_at, integration_log_id)
    values (b.id, p_amount, p_provider_reference, p_occurred_at, v_log);
    update public.trips set payment_status = 'confirmed' where id = v_trip and settlement_id is null;
  end if;

  if v_trip is null then return 'awaiting_trip'; end if;
  return public.settle_trip_if_ready(v_trip);
end;
$$;

revoke execute on function public.mark_prepaid_trip(),
  public.record_team10_payment_confirmation(text,numeric,text,text,text,timestamptz,uuid,text)
from public, anon, authenticated;
grant execute on function public.record_team10_payment_confirmation(text,numeric,text,text,text,timestamptz,uuid,text)
  to service_role;

commit;
