-- Purpose: hold GCash, Maya and card bookings that have no trusted payment confirmation. Covers bookings that
-- already exist and new ones, until the database owner lifts the pause for a method.
-- NOT YET APPLIED: requires owner approval. Requires schema.sql only, so it can be applied FIRST: it changes
-- no existing function, grant or policy.
-- Effect on a held booking, for every writer (app users, server code, database owner): no trip can be created
-- or moved onto it (so no driver can be assigned) and no settlement can be posted. The database owner can
-- still remove the rule itself (drop or disable the triggers, change the pause rows, edit wallets directly).
-- Not changed: booking and payment rows, payment methods, booking creation. Nothing is marked paid.
-- Released by: a Team 10 confirmation of the quoted amount (once 000009 exists), or convert_booking_to_cash().
-- Lift for one method, only after 000008 and 000009 are in use (bookings stored before stay held):
--   update public.dispatch_payment_pauses set lifted_at = now() where payment_method = 'gcash';
-- Rollback: supabase/rollback/20261203000011_pause_digital_dispatch_rollback.sql
begin;

-- Blocks new trips until commit, so none can slip in between this check and the triggers.
lock table public.trips in share row exclusive mode;

-- A digital trip that is already open could no longer be settled, leaving its driver and vehicle stuck.
do $$
declare v_count integer;
begin
  select count(*) into v_count from public.trips
    where payment_method <> 'cash' and status not in ('completed','cancelled','no_show');
  if v_count > 0 then
    raise exception '% open digital trip(s) exist; resolve them first', v_count;
  end if;
end $$;

create table public.dispatch_payment_pauses (
  payment_method public.payment_method primary key check (payment_method <> 'cash'),
  paused_at timestamptz not null default now(),
  lifted_at timestamptz,
  reason text not null
);
insert into public.dispatch_payment_pauses (payment_method, reason)
select method, 'Team 10 payment confirmation is not connected'
from unnest(array['gcash','maya','card']::public.payment_method[]) method;

-- Documented changes from a digital method to cash. The original method is kept here.
create table public.booking_payment_conversions (
  booking_id uuid primary key references public.bookings(id),
  original_method public.payment_method not null check (original_method <> 'cash'),
  reason text not null check (trim(reason) <> ''),
  evidence_reference text not null check (trim(evidence_reference) <> ''),
  converted_by uuid not null references public.profiles(id),
  converted_at timestamptz not null default now()
);

alter table public.dispatch_payment_pauses enable row level security;
alter table public.booking_payment_conversions enable row level security;
revoke all on public.dispatch_payment_pauses, public.booking_payment_conversions from anon, authenticated, service_role;
grant select on public.dispatch_payment_pauses, public.booking_payment_conversions to authenticated;
create policy "dispatch pauses read" on public.dispatch_payment_pauses for select to authenticated
  using (public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[]));
create policy "payment conversions read" on public.booking_payment_conversions for select to authenticated
  using (public.has_team9_role(array['administrator','fleet_auditor']::public.team9_role[]));

-- Is this digital booking still waiting for a trusted confirmation?
-- p_any_amount: settlement accepts any confirmation, because 000008 compares it with the authoritative fare.
-- Otherwise (assignment) the amount must equal the fare known before the ride: the booking quote, and only
-- where the quote is the authoritative fare. A metered fare does not exist yet, so such a booking stays held.
create function public.booking_payment_hold(p_booking_id uuid, p_any_amount boolean)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare v_confirmed boolean := false;
begin
  perform 1 from public.bookings b
    join public.dispatch_payment_pauses p on p.payment_method = b.payment_method
      and (p.lifted_at is null or b.created_at < p.lifted_at)
    where b.id = p_booking_id;
  if not found then return false; end if;
  -- Confirmations arrive with 000009 (and fare_source_rules with 000007). Until then nothing is confirmed.
  if to_regclass('public.booking_payment_confirmations') is not null then
    execute 'select exists (select 1 from public.booking_payment_confirmations c
      join public.bookings b on b.id = c.booking_id
      left join public.fare_source_rules r on r.service_type = b.service_type
      where c.booking_id = $1 and ($2 or (r.fare_source = ''booking_quote'' and c.amount = b.quoted_fare)))'
      into v_confirmed using p_booking_id, p_any_amount;
  end if;
  return not v_confirmed;
end;
$$;

create function public.refuse_held_digital_trip()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.booking_payment_hold(new.booking_id, false) then
    raise exception 'Booking is on hold until its digital payment is confirmed or it is converted to cash'
      using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger trips_refuse_held_digital before insert or update of booking_id on public.trips
  for each row execute function public.refuse_held_digital_trip();

create function public.refuse_unconfirmed_digital_settlement()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.booking_payment_hold((select booking_id from public.trips where id = new.trip_id), true) then
    raise exception 'Settlement refused: the digital payment is not confirmed' using errcode = '55000';
  end if;
  return new;
end;
$$;
create trigger settlements_refuse_unconfirmed before insert on public.trip_settlements
  for each row execute function public.refuse_unconfirmed_digital_settlement();

create function public.convert_booking_to_cash(p_booking_id uuid, p_reason text, p_evidence_reference text)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare b public.bookings%rowtype; v_confirmed boolean := false;
begin
  if not public.has_team9_role(array['administrator']::public.team9_role[]) then
    raise exception 'Not authorized to convert a booking to cash';
  end if;
  if coalesce(trim(p_reason), '') = '' or coalesce(trim(p_evidence_reference), '') = '' then
    raise exception 'Reason and evidence reference are required';
  end if;
  select * into b from public.bookings where id = p_booking_id for update;
  if not found then raise exception 'Booking not found'; end if;
  if exists (select 1 from public.booking_payment_conversions where booking_id = b.id) then return; end if;
  if b.payment_method = 'cash' then raise exception 'This booking is already paid in cash'; end if;
  if b.status not in ('new', 'queued') or exists (select 1 from public.trips where booking_id = b.id) then
    raise exception 'Only an unassigned booking can be converted';
  end if;
  if to_regclass('public.booking_payment_confirmations') is not null then
    execute 'select exists (select 1 from public.booking_payment_confirmations where booking_id = $1)'
      into v_confirmed using b.id;
  end if;
  if v_confirmed then raise exception 'A digital payment is already confirmed for this booking'; end if;

  insert into public.booking_payment_conversions (booking_id, original_method, reason, evidence_reference, converted_by)
  values (b.id, b.payment_method, trim(p_reason), trim(p_evidence_reference), auth.uid());
  update public.bookings set payment_method = 'cash' where id = b.id;
  insert into public.activity_logs (actor_id, action, entity_type, entity_id, description, metadata)
  values (auth.uid(), 'booking.converted_to_cash', 'booking', b.id, 'Digital booking converted to cash',
    jsonb_build_object('original_method', b.payment_method, 'evidence_reference', trim(p_evidence_reference)));
end;
$$;

revoke execute on function public.booking_payment_hold(uuid, boolean), public.refuse_held_digital_trip(),
  public.refuse_unconfirmed_digital_settlement(), public.convert_booking_to_cash(uuid, text, text)
from public, anon, authenticated, service_role;
grant execute on function public.convert_booking_to_cash(uuid, text, text) to authenticated;

commit;
