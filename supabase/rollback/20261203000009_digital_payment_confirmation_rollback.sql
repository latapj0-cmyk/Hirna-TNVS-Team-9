-- Removes the confirmation function and trigger and restores trip_paid_amount() to the 000008 version.
-- NOT restored: booking_payment_confirmations stays with its data. Digital trips already settled stay
-- settled; unsettled ones wait as 'awaiting_payment' even if a confirmation is stored.
begin;

drop trigger trips_mark_prepaid on public.trips;
drop function public.mark_prepaid_trip();
drop function public.record_team10_payment_confirmation(text,numeric,text,text,text,timestamptz,uuid,text);

create or replace function public.trip_paid_amount(p_trip_id uuid)
returns numeric language sql stable security definer set search_path = public, pg_temp
as $$
  select c.amount from public.cash_collections c join public.trips t on t.id = c.trip_id
  where t.id = p_trip_id and t.payment_method = 'cash';
$$;

commit;
