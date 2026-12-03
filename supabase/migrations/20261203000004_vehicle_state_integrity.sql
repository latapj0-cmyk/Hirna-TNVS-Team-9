-- Purpose: completing or cancelling a trip never makes a grounded or non-dispatchable vehicle available.
-- NOT YET APPLIED: requires owner approval. Requires 000003. No payment dependency.
-- Changes: new release_trip_vehicle(); new bodies for advance_trip_status() and the existing
-- complete_trip_and_settle() (fare handling unchanged there; only the vehicle release differs).
-- Rollback: supabase/rollback/20261203000004_vehicle_state_integrity_rollback.sql
begin;

do $$ begin
  if not (exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'drivers manage admin')) then raise exception 'Apply 20261203000003 first'; end if;
end $$;

-- Ends a trip's hold on a vehicle. Only 'assigned' and 'on_trip' belong to the trip: grounded,
-- maintenance and inactive are left alone. Lapsed documents hold the vehicle instead of releasing it.
create function public.release_trip_vehicle(p_vehicle_id uuid, p_trip_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_current boolean; v_status public.vehicle_status;
begin
  select status into v_status from public.vehicles where id = p_vehicle_id for update;
  if v_status not in ('assigned', 'on_trip') then return; end if;
  if exists (select 1 from public.trips where vehicle_id = p_vehicle_id and id <> p_trip_id
      and status not in ('completed', 'cancelled', 'no_show')) then
    return;
  end if;
  select not exists (
    select 1 from unnest(array['lto_or','lto_cr','mvir','pami_ctpl','ltfrb_pa_cpc']::public.document_type[]) required(doc)
    where not exists (select 1 from public.vehicle_documents x where x.vehicle_id = p_vehicle_id
      and x.document_type = required.doc and x.is_verified and x.valid_until >= current_date)
  ) into v_current;

  update public.vehicles
    set status = case when v_current then 'available' else 'maintenance' end::public.vehicle_status
    where id = p_vehicle_id;
  if not v_current then
    insert into public.activity_logs(actor_id, action, entity_type, entity_id, description)
    values (auth.uid(), 'vehicle.held', 'vehicle', p_vehicle_id, 'Held after trip: required documents are not current');
  end if;
end;
$$;

create or replace function public.advance_trip_status(
  p_trip_id uuid, p_next_status public.trip_status, p_note text default null
) returns void language plpgsql security definer set search_path = public, pg_temp
as $$
declare v_trip public.trips%rowtype; v_vehicle public.vehicle_status;
begin
  if not public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]) then
    raise exception 'Not authorized to update trip status';
  end if;
  select * into v_trip from public.trips where id = p_trip_id for update;
  if not found then raise exception 'Trip not found'; end if;
  if p_next_status = v_trip.status then return; end if; -- repeated request
  if v_trip.status in ('completed', 'cancelled', 'no_show') then
    raise exception 'Cannot change status of a closed trip';
  end if;
  if p_next_status = 'completed' then raise exception 'Use the trip completion function to complete a trip'; end if;
  if p_next_status not in ('cancelled', 'no_show') then
    if p_next_status < v_trip.status then raise exception 'Trip status cannot move backwards'; end if;
    select status into v_vehicle from public.vehicles where id = v_trip.vehicle_id for update;
    -- A passenger already on board may continue to be tracked; nothing else may proceed.
    if v_vehicle not in ('assigned', 'on_trip') and v_trip.status <> 'passenger_onboard' then
      raise exception 'Vehicle is % and cannot continue this trip', v_vehicle;
    end if;
  end if;

  update public.trips set status = p_next_status,
    started_at = case when p_next_status in ('passenger_onboard', 'in_progress') and started_at is null then now() else started_at end
  where id = p_trip_id;

  if p_next_status in ('passenger_onboard', 'in_progress') then
    update public.vehicles set status = 'on_trip' where id = v_trip.vehicle_id and status = 'assigned';
  elsif p_next_status in ('cancelled', 'no_show') then
    perform public.release_trip_vehicle(v_trip.vehicle_id, p_trip_id);
    update public.bookings set status = 'cancelled' where id = v_trip.booking_id;
  end if;

  insert into public.trip_status_events (trip_id, from_status, to_status, note, changed_by)
  values (p_trip_id, v_trip.status, p_next_status, coalesce(p_note, 'Status updated by dispatcher'), auth.uid());
end;
$$;

-- Same as before except that the vehicle is released through release_trip_vehicle().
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
    update public.vehicles set current_odometer_km=greatest(current_odometer_km,p_end_odometer_km)
      where id=t.vehicle_id;
    insert into public.vehicle_odometer_logs(vehicle_id,trip_id,previous_km,new_km,source,recorded_by)
      values(t.vehicle_id,t.id,t.start_odometer_km,p_end_odometer_km,'completed_trip',auth.uid());
  end if;
  perform public.release_trip_vehicle(t.vehicle_id, t.id);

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

revoke execute on function public.release_trip_vehicle(uuid,uuid) from public, anon, authenticated, service_role;

commit;
