-- Restores the access state observed on the live project on 2026-12-03, before migration 000003.
-- WARNING: this reopens the vulnerabilities that migration closes. Use only to recover a broken workflow.
-- The maintenance write policy returns to its live definition (administrator and store keeper).
begin;

do $$ begin
  if to_regprocedure('public.release_trip_vehicle(uuid,uuid)') is not null
    or to_regprocedure('public.adjust_stock(uuid,numeric,text,uuid)') is not null
    or to_regprocedure('public.record_vehicle_maintenance(uuid,text,text,timestamptz,numeric,text,numeric,text)') is not null
    or to_regprocedure('public.trip_authoritative_fare(uuid)') is not null
  then raise exception 'Roll back 20261203000004 to 20261203000009 first'; end if;end $$;

grant select, insert, update, delete, truncate, references, trigger, maintain on
  public.activity_logs,
  public.bookings,
  public.driver_documents,
  public.driver_payout_accounts,
  public.driver_wallets,
  public.drivers,
  public.fare_split_rules,
  public.fuel_logs,
  public.integration_logs,
  public.inventory_items,
  public.maintenance_requisitions,
  public.profiles,
  public.purchase_order_items,
  public.purchase_orders,
  public.report_exports,
  public.requisition_items,
  public.role_permissions,
  public.stock_movements,
  public.suppliers,
  public.trip_settlements,
  public.trip_status_events,
  public.trips,
  public.vehicle_documents,
  public.vehicle_maintenance_records,
  public.vehicle_odometer_logs,
  public.vehicles,
  public.wallet_transactions
to authenticated;
grant truncate, references, trigger, maintain on
  public.activity_logs,
  public.bookings,
  public.driver_documents,
  public.driver_payout_accounts,
  public.driver_wallets,
  public.drivers,
  public.fare_split_rules,
  public.fuel_logs,
  public.integration_logs,
  public.inventory_items,
  public.maintenance_requisitions,
  public.profiles,
  public.purchase_order_items,
  public.purchase_orders,
  public.report_exports,
  public.requisition_items,
  public.role_permissions,
  public.stock_movements,
  public.suppliers,
  public.trip_settlements,
  public.trip_status_events,
  public.trips,
  public.vehicle_documents,
  public.vehicle_maintenance_records,
  public.vehicle_odometer_logs,
  public.vehicles,
  public.wallet_transactions
to anon;
alter default privileges for role postgres in schema public grant truncate, references, trigger, maintain on tables to anon;
alter default privileges for role postgres in schema public grant truncate, references, trigger, maintain on tables to authenticated;

alter policy "drivers read staff" on public.drivers using (public.current_team9_role() is not null);
alter policy "driver docs read staff" on public.driver_documents using (public.current_team9_role() is not null);
alter policy "vehicle docs read staff" on public.vehicle_documents using (public.current_team9_role() is not null);
alter policy "bookings read staff" on public.bookings using (public.current_team9_role() is not null);
alter policy "trips read staff" on public.trips using (public.current_team9_role() is not null);
alter policy "trip events read staff" on public.trip_status_events using (public.current_team9_role() is not null);
alter policy "fare split rules read staff" on public.fare_split_rules using (public.current_team9_role() is not null);
alter policy "inventory read staff" on public.inventory_items using (public.current_team9_role() is not null);
alter policy "stock movements read staff" on public.stock_movements using (public.current_team9_role() is not null);
alter policy "suppliers read staff" on public.suppliers using (public.current_team9_role() is not null);
alter policy "PO read staff" on public.purchase_orders using (public.current_team9_role() is not null);
alter policy "PO items read staff" on public.purchase_order_items using (public.current_team9_role() is not null);

alter policy "drivers manage admin" on public.drivers
  using (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]));
alter policy "drivers manage admin" on public.drivers rename to "drivers manage admin dispatcher";
alter policy "vehicles manage admin" on public.vehicles
  using (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]));
alter policy "vehicles manage admin" on public.vehicles rename to "vehicles manage admin dispatcher";
alter policy "maintenance records admin manage" on public.vehicle_maintenance_records
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]));
alter policy "maintenance records admin manage" on public.vehicle_maintenance_records
  rename to "maintenance records manage admin store";

alter policy "wallets admin read" on public.driver_wallets
  using (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]));
alter policy "wallets admin read" on public.driver_wallets rename to "wallets admin dispatcher read";
alter policy "settlements admin dispatcher read" on public.trip_settlements
  using (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]));

-- Original eligibility bodies and search_path settings. Roll back 000004 to 000009 first.
create or replace function public.driver_is_dispatch_eligible(p_driver_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.drivers d
    where d.id=p_driver_id and d.status='qualified'
      and d.license_valid_until >= current_date
      and exists (select 1 from public.driver_documents x where x.driver_id=d.id and x.document_type='ltfrb_driver_accreditation' and x.is_verified and (x.valid_until is null or x.valid_until>=current_date))
      and exists (select 1 from public.driver_documents x where x.driver_id=d.id and x.document_type='nbi_clearance' and x.is_verified and x.valid_until>=current_date)
      and exists (select 1 from public.driver_documents x where x.driver_id=d.id and x.document_type='drug_test' and x.is_verified and x.valid_until>=current_date)
  );
$$;

create or replace function public.vehicle_is_dispatch_eligible(p_vehicle_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (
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

alter function public.current_team9_role() set search_path = public;
alter function public.has_team9_role(public.team9_role[]) set search_path = public;
alter function public.assign_booking(uuid,uuid,uuid) set search_path = public;
alter function public.advance_trip_status(uuid,public.trip_status,text) set search_path = public;
alter function public.complete_trip_and_settle(uuid,numeric,numeric,text) set search_path = public;
alter function public.issue_requisition_stock(uuid) set search_path = public;
alter function public.ground_vehicle_with_requisition(uuid,text,jsonb) set search_path = public;
alter function public.simulate_team10_booking(public.service_type,text,text,public.payment_method,numeric) set search_path = public;
alter function public.set_updated_at() reset search_path;

grant execute on function
  public.current_team9_role(), public.has_team9_role(public.team9_role[]),
  public.driver_is_dispatch_eligible(uuid), public.vehicle_is_dispatch_eligible(uuid),
  public.advance_trip_status(uuid,public.trip_status,text),
  public.simulate_team10_booking(public.service_type,text,text,public.payment_method,numeric),
  public.set_updated_at()
to public;
revoke execute on function public.current_team9_role(), public.has_team9_role(public.team9_role[]) from authenticated;

commit;
