-- Least-privilege grants and RLS for the four Team 9 roles. NOT YET APPLIED: requires owner approval.
-- No table, column, policy or data is dropped. assign_booking, complete_trip_and_settle,
-- issue_requisition_stock and ground_vehicle_with_requisition keep their bodies.
-- Rollback: supabase/rollback/20261203000003_authorization_hardening_rollback.sql
begin;

do $$ begin
  if not exists (select 1 from pg_proc where oid = to_regprocedure('public.handle_new_auth_user()')
      and proconfig = array['search_path=""'])
  then raise exception 'Apply 20261203000001 first'; end if;
end $$;

-- 1. Table privileges. RLS does not restrict TRUNCATE, so it must not be granted.
revoke all on all tables in schema public from anon;
revoke truncate, references, trigger, maintain on all tables in schema public from authenticated;
grant select on all tables in schema public to authenticated;

-- Tables written only by SECURITY DEFINER functions or trusted server processes.
revoke insert, update, delete on
  public.activity_logs, public.bookings, public.driver_wallets, public.integration_logs,
  public.report_exports, public.role_permissions, public.stock_movements, public.trip_settlements,
  public.trip_status_events, public.trips, public.vehicle_odometer_logs, public.wallet_transactions
from authenticated;
revoke insert, delete on public.profiles from authenticated;

-- Tables that have a role-restricted write policy.
grant update on public.profiles to authenticated;
grant insert, update, delete on
  public.drivers, public.driver_documents, public.driver_payout_accounts, public.vehicles,
  public.vehicle_documents, public.vehicle_maintenance_records, public.fare_split_rules, public.fuel_logs,
  public.suppliers, public.inventory_items, public.maintenance_requisitions, public.requisition_items,
  public.purchase_orders, public.purchase_order_items
to authenticated;

alter default privileges for role postgres in schema public revoke all on tables from anon;
alter default privileges for role postgres in schema public
  revoke truncate, references, trigger, maintain on tables from authenticated;

-- 2. Driver identity, licence and compliance data: not visible to the store keeper.
alter policy "drivers read staff" on public.drivers
  using (public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[]));
alter policy "driver docs read staff" on public.driver_documents
  using (public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[]));
alter policy "vehicle docs read staff" on public.vehicle_documents
  using (public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[]));

-- 3. Bookings and trips: not visible to the store keeper.
alter policy "bookings read staff" on public.bookings
  using (public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[]));
alter policy "trips read staff" on public.trips
  using (public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[]));
alter policy "trip events read staff" on public.trip_status_events
  using (public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[]));

-- 4. Driver master data, vehicle master data and maintenance history: administrator writes only.
--    This also protects service_interval_km, last_service_odometer_km, last_service_at,
--    driver qualification status and licence validity. Dispatch status changes go through RPCs.
alter policy "drivers manage admin dispatcher" on public.drivers
  using (public.current_team9_role() = 'administrator')
  with check (public.current_team9_role() = 'administrator');
alter policy "drivers manage admin dispatcher" on public.drivers rename to "drivers manage admin";

alter policy "vehicles manage admin dispatcher" on public.vehicles
  using (public.current_team9_role() = 'administrator')
  with check (public.current_team9_role() = 'administrator');
alter policy "vehicles manage admin dispatcher" on public.vehicles rename to "vehicles manage admin";

-- The write policy has a different name on the live project than in migration 000002.
do $$
declare p record;
begin
  for p in select policyname from pg_policies
    where schemaname = 'public' and tablename = 'vehicle_maintenance_records' and cmd = 'ALL'
  loop
    execute format($f$alter policy %I on public.vehicle_maintenance_records
      using (public.current_team9_role() = 'administrator')
      with check (public.current_team9_role() = 'administrator')$f$, p.policyname);
    if p.policyname <> 'maintenance records admin manage' then
      execute format('alter policy %I on public.vehicle_maintenance_records rename to %I',
        p.policyname, 'maintenance records admin manage');
    end if;
  end loop;
end $$;

-- 5. Financial records.
alter policy "wallets admin dispatcher read" on public.driver_wallets
  using (public.current_team9_role() = 'administrator');
alter policy "wallets admin dispatcher read" on public.driver_wallets rename to "wallets admin read";

-- A dispatcher sees only the settlements they performed.
alter policy "settlements admin dispatcher read" on public.trip_settlements
  using (public.current_team9_role() = 'administrator'
    or (public.current_team9_role() = 'operational_dispatcher' and settled_by = auth.uid()));

alter policy "fare split rules read staff" on public.fare_split_rules
  using (public.current_team9_role() = 'administrator');

-- 6. Store room and procurement: administrator, store keeper, and auditor read-only.
alter policy "inventory read staff" on public.inventory_items
  using (public.has_team9_role(array['administrator','store_keeper','fleet_auditor']::public.team9_role[]));
alter policy "stock movements read staff" on public.stock_movements
  using (public.has_team9_role(array['administrator','store_keeper','fleet_auditor']::public.team9_role[]));
alter policy "suppliers read staff" on public.suppliers
  using (public.has_team9_role(array['administrator','store_keeper','fleet_auditor']::public.team9_role[]));
alter policy "PO read staff" on public.purchase_orders
  using (public.has_team9_role(array['administrator','store_keeper','fleet_auditor']::public.team9_role[]));
alter policy "PO items read staff" on public.purchase_order_items
  using (public.has_team9_role(array['administrator','store_keeper','fleet_auditor']::public.team9_role[]));

-- 7. Eligibility checks answered anyone, including anonymous callers. Same rules, plus a role check.
create or replace function public.driver_is_dispatch_eligible(p_driver_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$
  select public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[])
    and exists (
    select 1 from public.drivers d
    where d.id=p_driver_id and d.status='qualified'
      and d.license_valid_until >= current_date
      and exists (select 1 from public.driver_documents x where x.driver_id=d.id and x.document_type='ltfrb_driver_accreditation' and x.is_verified and (x.valid_until is null or x.valid_until>=current_date))
      and exists (select 1 from public.driver_documents x where x.driver_id=d.id and x.document_type='nbi_clearance' and x.is_verified and x.valid_until>=current_date)
      and exists (select 1 from public.driver_documents x where x.driver_id=d.id and x.document_type='drug_test' and x.is_verified and x.valid_until>=current_date)
  );
$$;

create or replace function public.vehicle_is_dispatch_eligible(p_vehicle_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp
as $$
  select public.has_team9_role(array['administrator','operational_dispatcher','fleet_auditor']::public.team9_role[])
    and exists (
    select 1 from public.vehicles v
    where v.id=p_vehicle_id and v.status='available'
      and not exists (
        select required.doc from (values ('lto_or'::public.document_type),('lto_cr'::public.document_type),
          ('mvir'::public.document_type),('pami_ctpl'::public.document_type),('ltfrb_pa_cpc'::public.document_type)) required(doc)
        where not exists (select 1 from public.vehicle_documents x where x.vehicle_id=v.id and x.document_type=required.doc
          and x.is_verified and x.valid_until>=current_date)
      )
  );
$$;

-- 8. Function execution: nothing for anonymous callers; trigger functions are not callable at all.
revoke execute on function
  public.current_team9_role(), public.has_team9_role(public.team9_role[]),
  public.driver_is_dispatch_eligible(uuid), public.vehicle_is_dispatch_eligible(uuid),
  public.assign_booking(uuid,uuid,uuid), public.advance_trip_status(uuid,public.trip_status,text),
  public.complete_trip_and_settle(uuid,numeric,numeric,text), public.issue_requisition_stock(uuid),
  public.ground_vehicle_with_requisition(uuid,text,jsonb),
  public.simulate_team10_booking(public.service_type,text,text,public.payment_method,numeric),
  public.set_updated_at()
from public, anon, authenticated;

grant execute on function
  public.current_team9_role(), public.has_team9_role(public.team9_role[]),
  public.driver_is_dispatch_eligible(uuid), public.vehicle_is_dispatch_eligible(uuid),
  public.assign_booking(uuid,uuid,uuid), public.advance_trip_status(uuid,public.trip_status,text),
  public.complete_trip_and_settle(uuid,numeric,numeric,text), public.issue_requisition_stock(uuid),
  public.ground_vehicle_with_requisition(uuid,text,jsonb),
  public.simulate_team10_booking(public.service_type,text,text,public.payment_method,numeric)
to authenticated;

-- 9. Pin search_path so temporary objects cannot shadow application tables.
alter function public.current_team9_role() set search_path = public, pg_temp;
alter function public.has_team9_role(public.team9_role[]) set search_path = public, pg_temp;
alter function public.assign_booking(uuid,uuid,uuid) set search_path = public, pg_temp;
alter function public.advance_trip_status(uuid,public.trip_status,text) set search_path = public, pg_temp;
alter function public.complete_trip_and_settle(uuid,numeric,numeric,text) set search_path = public, pg_temp;
alter function public.issue_requisition_stock(uuid) set search_path = public, pg_temp;
alter function public.ground_vehicle_with_requisition(uuid,text,jsonb) set search_path = public, pg_temp;
alter function public.simulate_team10_booking(public.service_type,text,text,public.payment_method,numeric) set search_path = public, pg_temp;
alter function public.set_updated_at() set search_path = '';

commit;
