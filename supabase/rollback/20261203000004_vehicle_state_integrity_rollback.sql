-- Restores both function bodies and removes the helper. Reopens the grounded-vehicle release.
-- Roll back 000008 first: it depends on release_trip_vehicle().
begin;

do $$ begin
  if to_regprocedure('public.settle_trip_if_ready(uuid)') is not null
  then raise exception 'Roll back 20261203000008 first'; end if;
end $$;

create or replace function public.advance_trip_status(
  p_trip_id uuid,
  p_next_status public.trip_status,
  p_note text default null
)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_trip public.trips%rowtype;
begin
  if not public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]) then
    raise exception 'Not authorized to update trip status';
  end if;

  select * into v_trip from public.trips where id = p_trip_id for update;
  if not found then raise exception 'Trip not found'; end if;
  if v_trip.status in ('completed', 'cancelled', 'no_show') then
    raise exception 'Cannot change status of a closed trip';
  end if;
  if p_next_status = 'completed' then
    raise exception 'Use complete_trip_and_settle() to complete a trip';
  end if;

  update public.trips
  set
    status = p_next_status,
    started_at = case when p_next_status in ('passenger_onboard', 'in_progress') and started_at is null then now() else started_at end
  where id = p_trip_id;

  if p_next_status in ('passenger_onboard', 'in_progress') then
    update public.vehicles set status = 'on_trip' where id = v_trip.vehicle_id;
  elsif p_next_status in ('cancelled', 'no_show') then
    update public.vehicles set status = 'available' where id = v_trip.vehicle_id;
    update public.bookings set status = 'cancelled' where id = v_trip.booking_id;
  end if;

  insert into public.trip_status_events (trip_id, from_status, to_status, note, changed_by)
  values (p_trip_id, v_trip.status, p_next_status, coalesce(p_note, 'Status updated by dispatcher'), auth.uid());
end;
$$;

create or replace function public.complete_trip_and_settle(
  p_trip_id uuid,p_final_gross_fare numeric,p_end_odometer_km numeric,p_idempotency_key text
) returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  t public.trips%rowtype;
  v_gross numeric(12,2);
  v_driver numeric(12,2);
  v_fee numeric(12,2);
  v_wallet public.driver_wallets%rowtype;
  v_settlement uuid;
  v_outbox uuid;
  v_distance numeric(12,1);
begin
  if not public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]) then
    raise exception 'Not authorized to settle trips';
  end if;
  select * into t from public.trips where id=p_trip_id for update;
  if not found then raise exception 'Trip not found'; end if;
  if exists(select 1 from public.trip_settlements where trip_id=p_trip_id) then
    raise exception 'Trip already settled';
  end if;
  if t.status not in ('in_progress','passenger_onboard') then raise exception 'Trip is not ready for completion'; end if;
  if t.driver_share_rate is null then raise exception 'Driver share rate is not configured'; end if;
  if p_final_gross_fare < 0 then raise exception 'Invalid fare'; end if;
  v_gross := round(p_final_gross_fare,2);
  v_driver := round(v_gross*t.driver_share_rate,2);
  v_fee := v_gross-v_driver;
  select * into v_wallet from public.driver_wallets where driver_id=t.driver_id for update;
  if not found then raise exception 'Driver wallet not initialized'; end if;

  if t.payment_method in ('gcash','card','maya') then
    update public.driver_wallets set earned_payout_balance=earned_payout_balance+v_driver where driver_id=t.driver_id;
    insert into public.wallet_transactions(driver_id,wallet_kind,transaction_type,amount,balance_after,trip_id,description,created_by)
      select t.driver_id,'earned_payout','trip_credit',v_driver,
        earned_payout_balance,t.id,'Driver net share for completed trip',auth.uid()
      from public.driver_wallets where driver_id=t.driver_id;
  elsif t.payment_method='cash' then
    if v_wallet.prepaid_load_balance < v_fee then raise exception 'Insufficient prepaid load to deduct cash-ride commission'; end if;
    update public.driver_wallets set prepaid_load_balance=prepaid_load_balance-v_fee where driver_id=t.driver_id;
    insert into public.wallet_transactions(driver_id,wallet_kind,transaction_type,amount,balance_after,trip_id,description,created_by)
      select t.driver_id,'prepaid_load','cash_commission_debit',v_fee,
        prepaid_load_balance,t.id,'Platform commission deducted for cash ride',auth.uid()
      from public.driver_wallets where driver_id=t.driver_id;
  end if;

  insert into public.integration_logs(direction,source_team,target_team,event_type,idempotency_key,payload)
  values('outbound','team9','team5','trip.settlement.posted',p_idempotency_key,
    jsonb_build_object('trip_id',t.id,'booking_id',t.booking_id,'driver_id',t.driver_id,
      'gross_fare',v_gross,'driver_net_share',v_driver,'platform_fee',v_fee,
      'payment_method',t.payment_method,'currency','PHP'))
  returning id into v_outbox;

  insert into public.trip_settlements(trip_id,gross_fare,driver_net_share,platform_fee,payment_method,settled_by,team5_outbox_event_id)
  values(t.id,v_gross,v_driver,v_fee,t.payment_method,auth.uid(),v_outbox)
  returning id into v_settlement;

  v_distance := coalesce(t.actual_distance_km,0);
  if p_end_odometer_km is not null then
    if t.start_odometer_km is null or p_end_odometer_km < t.start_odometer_km then raise exception 'Invalid end odometer'; end if;
    v_distance := p_end_odometer_km-t.start_odometer_km;
    update public.vehicles set current_odometer_km=greatest(current_odometer_km,p_end_odometer_km),status='available'
      where id=t.vehicle_id;
    insert into public.vehicle_odometer_logs(vehicle_id,trip_id,previous_km,new_km,source,recorded_by)
      values(t.vehicle_id,t.id,t.start_odometer_km,p_end_odometer_km,'completed_trip',auth.uid());
  else
    update public.vehicles set status='available' where id=t.vehicle_id;
  end if;

  update public.trips set status='completed',completed_at=now(),final_gross_fare=v_gross,
    end_odometer_km=p_end_odometer_km,actual_distance_km=v_distance,settlement_id=v_settlement
    where id=t.id;
  update public.drivers set total_trips=total_trips+1 where id=t.driver_id;
  insert into public.trip_status_events(trip_id,from_status,to_status,note,changed_by)
    values(t.id,t.status,'completed','Trip completed and settled atomically',auth.uid());
  insert into public.activity_logs(actor_id,action,entity_type,entity_id,description)
    values(auth.uid(),'trip.settled','trip',t.id,'Trip completed; wallet and Team 5 outbox updated');
  return v_settlement;
end;
$$;

drop function public.release_trip_vehicle(uuid,uuid);

commit;
