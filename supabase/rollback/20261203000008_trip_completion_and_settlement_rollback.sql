-- Restores the old settlement function's privilege and removes the new functions and the ledger index.
-- Roll back 000009 first. Reopens the dispatcher-chosen fare.
-- NOT restored: cash_collections, trips.payment_status, its type and index stay with their data.
-- Trips completed but not yet settled CANNOT be settled by the old function (it needs an open trip):
-- this script refuses to run while any exist. Settle or resolve them first:
--   select id from public.trips where status = 'completed' and settlement_id is null;
begin;

do $$ begin
  if to_regprocedure('public.record_team10_payment_confirmation(text,numeric,text,text,text,timestamptz,uuid,text)') is not null
  then raise exception 'Roll back 20261203000009 first'; end if;
  if exists (select 1 from public.trips where status = 'completed' and settlement_id is null)
  then raise exception 'Completed trips are still unsettled; resolve them first'; end if;
end $$;

grant execute on function public.complete_trip_and_settle(uuid,numeric,numeric,text) to authenticated;
drop function public.complete_trip(uuid,numeric);
drop function public.record_cash_collection(uuid,numeric,text);
drop function public.settle_trip(uuid);
drop function public.settle_trip_if_ready(uuid);
drop function public.trip_paid_amount(uuid);
drop index public.wallet_transactions_trip_once_idx;

commit;
