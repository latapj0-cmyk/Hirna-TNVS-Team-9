-- Purpose: separate trip completion, payment and settlement. Completion ends the ride and releases the
-- vehicle (subject to 000004); money moves only when payment is collected and matches the fare.
-- NOT YET APPLIED: requires owner approval. Requires 000004 and 000007.
-- Deployable before Team 10: cash settles; GCash, card and Maya trips complete and wait as 'awaiting_payment'.
-- The old four-argument settlement function is kept but made uncallable.
-- Rollback: supabase/rollback/20261203000008_trip_completion_and_settlement_rollback.sql
begin;

do $$ begin
  if to_regprocedure('public.release_trip_vehicle(uuid,uuid)') is null
    or to_regprocedure('public.trip_authoritative_fare(uuid)') is null
  then raise exception 'Apply 20261203000004 and 20261203000007 first'; end if;
end $$;

-- Four separate states: trips.status (ride), trips.payment_status (money received),
-- trips.settlement_id (wallet and ledger posted), vehicles.status (availability).
create type public.payment_status as enum ('pending', 'collected', 'confirmed', 'mismatch');
alter table public.trips add column payment_status public.payment_status default 'pending';
-- Trips settled the old way carry no payment evidence: leave unknown rather than claim it.
update public.trips set payment_status = null where settlement_id is not null;
create index trips_unsettled_idx on public.trips (payment_status) where status = 'completed' and settlement_id is null;

-- Cash received by the driver, as attested by a signed-in staff member.
create table public.cash_collections (
  trip_id uuid primary key references public.trips(id),
  amount numeric(12,2) not null check (amount >= 0),
  currency char(3) not null default 'PHP' check (currency = 'PHP'),
  receipt_reference text,
  recorded_by uuid not null references public.profiles(id),
  recorded_at timestamptz not null default now()
);
alter table public.cash_collections enable row level security;
create policy "cash collections admin auditor or recorder read" on public.cash_collections for select to authenticated
  using (public.has_team9_role(array['administrator','fleet_auditor']::public.team9_role[])
    or (public.current_team9_role() = 'operational_dispatcher' and recorded_by = auth.uid()));
revoke all on public.cash_collections from anon, authenticated;
grant select on public.cash_collections to authenticated;

-- One ledger entry per trip, wallet and kind: a second credit is impossible even if a check is bypassed.
create unique index wallet_transactions_trip_once_idx
  on public.wallet_transactions (trip_id, wallet_kind, transaction_type) where trip_id is not null;

-- Internal. Amount received for a trip, or null. 000009 adds confirmed digital payments.
create function public.trip_paid_amount(p_trip_id uuid)
returns numeric language sql stable security definer set search_path = public, pg_temp
as $$
  select c.amount from public.cash_collections c join public.trips t on t.id = c.trip_id
  where t.id = p_trip_id and t.payment_method = 'cash';
$$;

-- Internal, idempotent. Posts the wallet entry, settlement and Team 5 event in one transaction, or does
-- nothing and says why. It never raises for a business reason, so the caller's evidence is kept.
create function public.settle_trip_if_ready(p_trip_id uuid)
returns text language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  t public.trips%rowtype; b public.bookings%rowtype; w public.driver_wallets%rowtype;
  v_gross numeric(12,2); v_paid numeric(12,2); v_driver numeric(12,2); v_fee numeric(12,2);
  v_balance numeric(12,2); v_ledger uuid; v_outbox uuid; v_settlement uuid;
begin
  select * into t from public.trips where id = p_trip_id for update;
  if not found then raise exception 'Trip not found'; end if;
  if exists (select 1 from public.trip_settlements where trip_id = t.id) then return 'settled'; end if;
  if t.status <> 'completed' then return 'not_completed'; end if;
  v_gross := public.trip_authoritative_fare(t.id);
  if v_gross is null then return 'awaiting_fare'; end if;
  v_paid := public.trip_paid_amount(t.id);
  if v_paid is null then return 'awaiting_payment'; end if;
  if v_paid <> v_gross then
    update public.trips set payment_status = 'mismatch' where id = t.id;
    return 'payment_mismatch';
  end if;
  update public.trips set payment_status = case when t.payment_method = 'cash' then 'collected' else 'confirmed' end::public.payment_status
    where id = t.id;

  select * into w from public.driver_wallets where driver_id = t.driver_id for update;
  if not found or t.driver_share_rate is null then return 'configuration_missing'; end if;
  select * into b from public.bookings where id = t.booking_id;
  v_driver := round(v_gross * t.driver_share_rate, 2);
  v_fee := v_gross - v_driver;

  if t.payment_method = 'cash' then
    if w.prepaid_load_balance < v_fee then return 'insufficient_prepaid_load'; end if;
    if v_fee > 0 then
      update public.driver_wallets set prepaid_load_balance = prepaid_load_balance - v_fee
        where driver_id = t.driver_id returning prepaid_load_balance into v_balance;
      insert into public.wallet_transactions(driver_id,wallet_kind,transaction_type,amount,balance_after,trip_id,description,created_by)
      values (t.driver_id,'prepaid_load','cash_commission_debit',v_fee,v_balance,t.id,'Platform commission deducted for cash ride',auth.uid())
      returning id into v_ledger;
    end if;
  elsif v_driver > 0 then
    update public.driver_wallets set earned_payout_balance = earned_payout_balance + v_driver
      where driver_id = t.driver_id returning earned_payout_balance into v_balance;
    insert into public.wallet_transactions(driver_id,wallet_kind,transaction_type,amount,balance_after,trip_id,description,created_by)
    values (t.driver_id,'earned_payout','trip_credit',v_driver,v_balance,t.id,'Driver net share for completed trip',auth.uid())
    returning id into v_ledger;
  end if;

  insert into public.integration_logs(direction,source_team,target_team,event_type,idempotency_key,payload)
  values ('outbound','team9','team5','trip.settlement.posted','trip-settlement-' || t.id::text,
    jsonb_build_object('trip_id',t.id,'booking_id',t.booking_id,'external_booking_id',b.team10_booking_id,
      'driver_id',t.driver_id,'gross_fare',v_gross,'driver_net_share',v_driver,'platform_fee',v_fee,
      'payment_method',t.payment_method,'currency','PHP','wallet_transaction_id',v_ledger,'settled_at',now()))
  returning id into v_outbox;
  insert into public.trip_settlements(trip_id,gross_fare,driver_net_share,platform_fee,payment_method,settled_by,team5_outbox_event_id)
  values (t.id,v_gross,v_driver,v_fee,t.payment_method,auth.uid(),v_outbox)
  returning id into v_settlement;
  update public.trips set final_gross_fare = v_gross, settlement_id = v_settlement where id = t.id;
  insert into public.activity_logs(actor_id,action,entity_type,entity_id,description,metadata)
  values (auth.uid(),'trip.settled','trip',t.id,'Wallet and Team 5 outbox updated',
    jsonb_build_object('settlement_id',v_settlement,'gross_fare',v_gross,'quoted_fare',b.quoted_fare,
      'driver_share_rate',t.driver_share_rate,'driver_net_share',v_driver,'platform_fee',v_fee));
  return 'settled';
end;
$$;

-- Ends the ride. Takes no money argument. Returns the settlement state; repeating it is safe.
create function public.complete_trip(p_trip_id uuid, p_end_odometer_km numeric)
returns text language plpgsql security definer set search_path = public, pg_temp
as $$
declare t public.trips%rowtype; v_distance numeric(12,1);
begin
  if not public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]) then
    raise exception 'Not authorized to complete trips';
  end if;
  select * into t from public.trips where id = p_trip_id for update;
  if not found then raise exception 'Trip not found'; end if;
  if t.status = 'completed' then return public.settle_trip_if_ready(t.id); end if;
  if t.status not in ('in_progress','passenger_onboard') then raise exception 'Trip is not ready for completion'; end if;

  v_distance := coalesce(t.actual_distance_km, 0);
  if p_end_odometer_km is not null then
    if t.start_odometer_km is null or p_end_odometer_km < t.start_odometer_km then raise exception 'Invalid end odometer'; end if;
    v_distance := p_end_odometer_km - t.start_odometer_km;
    update public.vehicles set current_odometer_km = greatest(current_odometer_km, p_end_odometer_km) where id = t.vehicle_id;
    insert into public.vehicle_odometer_logs(vehicle_id,trip_id,previous_km,new_km,source,recorded_by)
    values (t.vehicle_id,t.id,t.start_odometer_km,p_end_odometer_km,'completed_trip',auth.uid());
  end if;
  update public.trips set status = 'completed', completed_at = now(), end_odometer_km = p_end_odometer_km,
    actual_distance_km = v_distance where id = t.id;
  perform public.release_trip_vehicle(t.vehicle_id, t.id);
  update public.drivers set total_trips = total_trips + 1 where id = t.driver_id;
  insert into public.trip_status_events(trip_id,from_status,to_status,note,changed_by)
  values (t.id,t.status,'completed','Ride completed',auth.uid());
  insert into public.activity_logs(actor_id,action,entity_type,entity_id,description)
  values (auth.uid(),'trip.completed','trip',t.id,'Ride completed; settlement handled separately');
  return public.settle_trip_if_ready(t.id);
end;
$$;

-- Attests that the fare was collected in cash. The amount must equal the fare: it cannot change it.
create function public.record_cash_collection(p_trip_id uuid, p_amount numeric, p_receipt_reference text default null)
returns text language plpgsql security definer set search_path = public, pg_temp
as $$
declare t public.trips%rowtype; c public.cash_collections%rowtype; v_fare numeric(12,2);
begin
  if not public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]) then
    raise exception 'Not authorized to record cash collection';
  end if;
  select * into t from public.trips where id = p_trip_id for update;
  if not found then raise exception 'Trip not found'; end if;
  if t.payment_method <> 'cash' then raise exception 'This trip is not paid in cash'; end if;
  if t.status <> 'completed' then raise exception 'Complete the trip first'; end if;
  select * into c from public.cash_collections where trip_id = t.id;
  if found then
    if c.amount is distinct from p_amount then raise exception 'A different collection is already recorded'; end if;
    return public.settle_trip_if_ready(t.id);
  end if;
  v_fare := public.trip_authoritative_fare(t.id);
  if v_fare is null then raise exception 'The fare is not final yet'; end if;
  if p_amount is distinct from v_fare then raise exception 'Collected amount must equal the trip fare'; end if;

  insert into public.cash_collections(trip_id, amount, receipt_reference, recorded_by)
  values (t.id, v_fare, p_receipt_reference, auth.uid());
  update public.trips set payment_status = 'collected' where id = t.id;
  insert into public.activity_logs(actor_id,action,entity_type,entity_id,description,metadata)
  values (auth.uid(),'trip.cash_collected','trip',t.id,'Cash collection recorded',
    jsonb_build_object('amount',v_fare,'driver_id',t.driver_id,'receipt_reference',p_receipt_reference));
  return public.settle_trip_if_ready(t.id);
end;
$$;

-- Retries settlement after a blocker is cleared (meter verified, fare adjusted, load topped up).
create function public.settle_trip(p_trip_id uuid)
returns text language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]) then
    raise exception 'Not authorized to settle trips';
  end if;
  return public.settle_trip_if_ready(p_trip_id);
end;
$$;

revoke execute on function
  public.trip_paid_amount(uuid), public.settle_trip_if_ready(uuid), public.complete_trip(uuid,numeric),
  public.record_cash_collection(uuid,numeric,text), public.settle_trip(uuid),
  public.complete_trip_and_settle(uuid,numeric,numeric,text)
from public, anon, authenticated;
grant execute on function
  public.complete_trip(uuid,numeric), public.record_cash_collection(uuid,numeric,text), public.settle_trip(uuid)
to authenticated;

commit;
