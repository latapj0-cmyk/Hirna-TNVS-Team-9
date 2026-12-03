-- Exact schema restore. Releases every held booking: the old settlement function could then credit a driver
-- for an unconfirmed digital payment. Refuses while cash conversions exist, because their record would be lost.
begin;

do $$ begin
  if exists (select 1 from public.booking_payment_conversions) then
    raise exception 'Cash conversions are recorded; export them before dropping the table';
  end if;
end $$;

drop trigger trips_refuse_held_digital on public.trips;
drop trigger settlements_refuse_unconfirmed on public.trip_settlements;
drop function public.refuse_held_digital_trip();
drop function public.refuse_unconfirmed_digital_settlement();
drop function public.convert_booking_to_cash(uuid, text, text);
drop function public.booking_payment_hold(uuid, boolean);
drop table public.booking_payment_conversions;
drop table public.dispatch_payment_pauses;

commit;
