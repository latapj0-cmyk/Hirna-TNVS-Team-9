-- Hirna Fleet & Dispatch — Team 9
-- PostgreSQL / Supabase schema baseline. Apply to a NEW project or adapt into ordered migrations.
-- Review legal policy, payout rates, RLS membership and partner API contracts before production.
begin;

create extension if not exists pgcrypto;

-- Enums
create type public.team9_role as enum ('administrator','operational_dispatcher','store_keeper','fleet_auditor');
create type public.driver_status as enum ('pending','qualified','disqualified','suspended','inactive');
create type public.vehicle_status as enum ('available','assigned','on_trip','grounded','maintenance','inactive');
create type public.document_type as enum (
  'lto_professional_license','ltfrb_driver_accreditation','nbi_clearance','police_clearance','drug_test',
  'lto_or','lto_cr','mvir','pami_ctpl','ltfrb_pa_cpc'
);
create type public.service_type as enum ('city_ride','airport_transfer','intercity','parcel_delivery','metered_taxi');
create type public.payment_method as enum ('gcash','card','cash','maya');
create type public.booking_status as enum ('new','queued','assigned','cancelled','expired');
create type public.trip_status as enum ('assigned','driver_en_route','arrived','passenger_onboard','in_progress','completed','cancelled','no_show');
create type public.wallet_kind as enum ('earned_payout','prepaid_load');
create type public.wallet_txn_type as enum ('trip_credit','cash_commission_debit','top_up','payout_debit','adjustment','refund');
create type public.integration_direction as enum ('inbound','outbound');
create type public.integration_status as enum ('received','queued','processing','succeeded','retrying','failed','dead_letter');
create type public.inventory_unit as enum ('piece','liter','set','box','bottle');
create type public.stock_movement_type as enum ('receipt','requisition_issue','adjustment','return');
create type public.requisition_status as enum ('draft','submitted','issued','cancelled');
create type public.purchase_order_status as enum ('draft','submitted_to_team6','acknowledged','partially_received','received','cancelled');

-- Shared identity / RBAC
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  email text not null unique,
  role public.team9_role not null default 'operational_dispatcher',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.role_permissions (
  role public.team9_role not null,
  permission text not null,
  primary key (role, permission)
);

insert into public.role_permissions(role,permission) values
('administrator','*'),
('operational_dispatcher','dashboard.read'),('operational_dispatcher','drivers.read'),('operational_dispatcher','fleet.read'),
('operational_dispatcher','dispatch.manage'),('operational_dispatcher','trips.settle'),
('store_keeper','dashboard.read'),('store_keeper','inventory.manage'),('store_keeper','suppliers.manage'),
('store_keeper','requisitions.manage'),('store_keeper','purchase_orders.manage'),
('fleet_auditor','dashboard.read'),('fleet_auditor','drivers.read'),('fleet_auditor','fleet.read'),
('fleet_auditor','reports.read'),('fleet_auditor','activity_logs.read')
on conflict do nothing;

-- Driver Information System
create table public.drivers (
  id uuid primary key default gen_random_uuid(),
  driver_code text not null unique,
  external_hr_employee_id text,
  first_name text not null,
  middle_name text,
  last_name text not null,
  mobile_number text,
  email text,
  lto_license_number text,
  lto_dl_codes text[] not null default '{}',
  license_valid_until date,
  ltfrb_accreditation_number text,
  status public.driver_status not null default 'pending',
  passenger_rating numeric(3,2) check (passenger_rating between 0 and 5),
  total_trips integer not null default 0 check (total_trips >= 0),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index drivers_status_idx on public.drivers(status);
create index drivers_name_idx on public.drivers(last_name,first_name);

create table public.driver_documents (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.drivers(id) on delete cascade,
  document_type public.document_type not null,
  document_number text,
  issued_at date,
  valid_until date,
  storage_path text,
  verified_by uuid references public.profiles(id),
  verified_at timestamptz,
  is_verified boolean not null default false,
  notes text,
  created_at timestamptz not null default now(),
  unique(driver_id,document_type,document_number)
);
create index driver_documents_expiry_idx on public.driver_documents(document_type,valid_until);

create table public.driver_payout_accounts (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.drivers(id) on delete cascade,
  method public.payment_method not null check (method in ('gcash','maya')),
  account_name text not null,
  account_number_masked text not null,
  provider_token_ref text,
  is_primary boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Fleet Management
create table public.vehicles (
  id uuid primary key default gen_random_uuid(),
  vehicle_code text not null unique,
  make text not null,
  model text not null,
  model_year integer check (model_year between 1990 and 2100),
  plate_number text not null unique,
  vehicle_class text not null,
  service_tier text not null,
  seating_capacity smallint not null check (seating_capacity > 0),
  ownership_type text not null check (ownership_type in ('operator_owned','boundary','independent_partner')),
  status public.vehicle_status not null default 'available',
  current_odometer_km numeric(12,1) not null default 0 check (current_odometer_km >= 0),
  external_fleet_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index vehicles_status_idx on public.vehicles(status);

create table public.vehicle_documents (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references public.vehicles(id) on delete cascade,
  document_type public.document_type not null check (document_type in ('lto_or','lto_cr','mvir','pami_ctpl','ltfrb_pa_cpc')),
  document_number text,
  issued_at date,
  valid_until date,
  storage_path text,
  is_verified boolean not null default false,
  verified_by uuid references public.profiles(id),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  unique(vehicle_id,document_type,document_number)
);
create index vehicle_documents_expiry_idx on public.vehicle_documents(document_type,valid_until);

create table public.vehicle_odometer_logs (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references public.vehicles(id),
  trip_id uuid,
  previous_km numeric(12,1) not null,
  new_km numeric(12,1) not null check (new_km >= previous_km),
  distance_km numeric(12,1) generated always as (new_km-previous_km) stored,
  source text not null,
  recorded_by uuid references public.profiles(id),
  recorded_at timestamptz not null default now()
);

-- Dispatch & Trips
create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  team10_booking_id text unique,
  service_type public.service_type not null,
  pickup_label text not null,
  pickup_lat numeric(9,6),
  pickup_lng numeric(9,6),
  dropoff_label text not null,
  dropoff_lat numeric(9,6),
  dropoff_lng numeric(9,6),
  passenger_reference text,
  payment_method public.payment_method not null,
  quoted_fare numeric(12,2) not null check (quoted_fare >= 0),
  currency char(3) not null default 'PHP' check (currency='PHP'),
  status public.booking_status not null default 'new',
  requested_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  check (pickup_lat is null or pickup_lat between -90 and 90),
  check (pickup_lng is null or pickup_lng between -180 and 180),
  check (dropoff_lat is null or dropoff_lat between -90 and 90),
  check (dropoff_lng is null or dropoff_lng between -180 and 180)
);
create index bookings_queue_idx on public.bookings(status,requested_at);

create table public.trips (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null unique references public.bookings(id),
  driver_id uuid not null references public.drivers(id),
  vehicle_id uuid not null references public.vehicles(id),
  status public.trip_status not null default 'assigned',
  assigned_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  start_odometer_km numeric(12,1),
  end_odometer_km numeric(12,1),
  actual_distance_km numeric(12,1) check (actual_distance_km is null or actual_distance_km >= 0),
  final_gross_fare numeric(12,2) check (final_gross_fare is null or final_gross_fare >= 0),
  driver_share_rate numeric(5,4) check (driver_share_rate between 0 and 1),
  payment_method public.payment_method not null,
  settlement_id uuid,
  created_at timestamptz not null default now()
);
create index trips_status_idx on public.trips(status,assigned_at);
create index trips_driver_idx on public.trips(driver_id,created_at desc);

create table public.fare_split_rules (
  id uuid primary key default gen_random_uuid(),
  service_type public.service_type not null,
  driver_share_rate numeric(5,4) not null check (driver_share_rate > 0 and driver_share_rate <= 1),
  effective_from timestamptz not null default now(),
  effective_until timestamptz,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (effective_until is null or effective_until > effective_from)
);
create index fare_split_rules_lookup_idx on public.fare_split_rules(service_type,is_active,effective_from desc);

create table public.trip_status_events (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips(id) on delete cascade,
  from_status public.trip_status,
  to_status public.trip_status not null,
  note text,
  changed_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

-- Wallet / settlement
create table public.driver_wallets (
  driver_id uuid primary key references public.drivers(id) on delete cascade,
  earned_payout_balance numeric(12,2) not null default 0 check (earned_payout_balance >= 0),
  prepaid_load_balance numeric(12,2) not null default 0 check (prepaid_load_balance >= 0),
  currency char(3) not null default 'PHP' check (currency='PHP'),
  updated_at timestamptz not null default now()
);

create table public.wallet_transactions (
  id uuid primary key default gen_random_uuid(),
  driver_id uuid not null references public.drivers(id),
  wallet_kind public.wallet_kind not null,
  transaction_type public.wallet_txn_type not null,
  amount numeric(12,2) not null check (amount > 0),
  balance_after numeric(12,2) not null check (balance_after >= 0),
  trip_id uuid references public.trips(id),
  external_reference text,
  description text not null,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index wallet_txn_driver_idx on public.wallet_transactions(driver_id,created_at desc);

create table public.trip_settlements (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null unique references public.trips(id),
  gross_fare numeric(12,2) not null check (gross_fare >= 0),
  driver_net_share numeric(12,2) not null check (driver_net_share >= 0),
  platform_fee numeric(12,2) not null check (platform_fee >= 0),
  payment_method public.payment_method not null,
  currency char(3) not null default 'PHP' check (currency='PHP'),
  settled_at timestamptz not null default now(),
  settled_by uuid references public.profiles(id),
  team5_outbox_event_id uuid
);

-- Fuel / consumables
create table public.fuel_logs (
  id uuid primary key default gen_random_uuid(),
  vehicle_id uuid not null references public.vehicles(id),
  logged_at timestamptz not null default now(),
  odometer_km numeric(12,1) not null check (odometer_km >= 0),
  liters numeric(10,3) not null check (liters > 0),
  price_per_liter numeric(10,2) not null check (price_per_liter >= 0),
  total_cost numeric(12,2) generated always as (liters*price_per_liter) stored,
  fuel_type text not null default 'gasoline',
  station_name text,
  receipt_reference text,
  recorded_by uuid references public.profiles(id)
);

-- Store room / suppliers / requisitions / POs
create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  supplier_code text not null unique,
  name text not null,
  contact_person text,
  mobile_number text,
  email text,
  address text,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.inventory_items (
  id uuid primary key default gen_random_uuid(),
  sku text not null unique,
  name text not null,
  description text,
  unit public.inventory_unit not null default 'piece',
  quantity_on_hand numeric(12,2) not null default 0 check (quantity_on_hand >= 0),
  reorder_threshold numeric(12,2) not null default 0 check (reorder_threshold >= 0),
  default_supplier_id uuid references public.suppliers(id),
  unit_cost numeric(12,2) not null default 0 check (unit_cost >= 0),
  updated_at timestamptz not null default now()
);

create table public.maintenance_requisitions (
  id uuid primary key default gen_random_uuid(),
  requisition_number text not null unique,
  vehicle_id uuid not null references public.vehicles(id),
  reason text not null,
  status public.requisition_status not null default 'draft',
  requested_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create table public.requisition_items (
  id uuid primary key default gen_random_uuid(),
  requisition_id uuid not null references public.maintenance_requisitions(id) on delete cascade,
  inventory_item_id uuid not null references public.inventory_items(id),
  quantity numeric(12,2) not null check (quantity > 0),
  issued_quantity numeric(12,2) not null default 0 check (issued_quantity >= 0 and issued_quantity <= quantity)
);

create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  po_number text not null unique,
  supplier_id uuid references public.suppliers(id),
  team6_external_po_id text,
  status public.purchase_order_status not null default 'draft',
  requested_by uuid references public.profiles(id),
  submitted_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  purchase_order_id uuid not null references public.purchase_orders(id) on delete cascade,
  inventory_item_id uuid not null references public.inventory_items(id),
  quantity numeric(12,2) not null check (quantity > 0),
  unit_cost numeric(12,2) not null default 0 check (unit_cost >= 0)
);

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  inventory_item_id uuid not null references public.inventory_items(id),
  movement_type public.stock_movement_type not null,
  quantity_delta numeric(12,2) not null check (quantity_delta <> 0),
  requisition_id uuid references public.maintenance_requisitions(id),
  purchase_order_id uuid references public.purchase_orders(id),
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

-- Integration outbox / API logs. Redact secrets and unnecessary personal data before insertion.
create table public.integration_logs (
  id uuid primary key default gen_random_uuid(),
  direction public.integration_direction not null,
  source_team text not null check (source_team in ('team5','team6','team9','team10')),
  target_team text not null check (target_team in ('team5','team6','team9','team10')),
  event_type text not null,
  schema_version text not null default '1.0',
  correlation_id uuid not null default gen_random_uuid(),
  idempotency_key text not null unique,
  external_reference text,
  status public.integration_status not null default 'queued',
  payload jsonb not null default '{}'::jsonb,
  response_payload jsonb,
  http_status integer,
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);
create index integration_queue_idx on public.integration_logs(status,next_attempt_at,created_at);
create index integration_team_idx on public.integration_logs(target_team,event_type,created_at desc);

create table public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  description text not null,
  metadata jsonb not null default '{}'::jsonb,
  ip_address inet,
  created_at timestamptz not null default now()
);
create index activity_logs_created_idx on public.activity_logs(created_at desc);

create table public.report_exports (
  id uuid primary key default gen_random_uuid(),
  report_type text not null,
  filters jsonb not null default '{}'::jsonb,
  storage_path text,
  requested_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz
);

-- Circular references added after both sides exist.
alter table public.vehicle_odometer_logs add constraint vehicle_odometer_trip_fk
  foreign key (trip_id) references public.trips(id);
alter table public.trips add constraint trips_settlement_fk
  foreign key (settlement_id) references public.trip_settlements(id);
alter table public.trip_settlements add constraint settlement_team5_outbox_fk
  foreign key (team5_outbox_event_id) references public.integration_logs(id);

-- Updated timestamp helper
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end;
$$;
create trigger profiles_updated_at before update on public.profiles for each row execute function public.set_updated_at();
create trigger drivers_updated_at before update on public.drivers for each row execute function public.set_updated_at();
create trigger vehicles_updated_at before update on public.vehicles for each row execute function public.set_updated_at();
create trigger wallets_updated_at before update on public.driver_wallets for each row execute function public.set_updated_at();
create trigger inventory_updated_at before update on public.inventory_items for each row execute function public.set_updated_at();

-- Current-user role helper; SECURITY DEFINER avoids recursive profile RLS.
create or replace function public.current_team9_role()
returns public.team9_role
language sql stable security definer set search_path = public
as $$ select role from public.profiles where id = auth.uid() and is_active = true $$;

create or replace function public.has_team9_role(allowed public.team9_role[])
returns boolean language sql stable security definer set search_path = public
as $$ select coalesce(public.current_team9_role() = any(allowed),false) $$;

-- Eligibility is deliberately strict: all required document categories must be verified and unexpired.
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

-- Atomic dispatch assignment; UI must use this RPC rather than directly inserting a trip.
create or replace function public.assign_booking(p_booking_id uuid,p_driver_id uuid,p_vehicle_id uuid)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_trip_id uuid; v_share_rate numeric(5,4); v_start_odometer numeric(12,1); v_service public.service_type;
begin
  if not public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]) then
    raise exception 'Not authorized to assign trips';
  end if;
  perform 1 from public.bookings where id=p_booking_id and status in ('new','queued') for update;
  if not found then raise exception 'Booking is not available for assignment'; end if;
  if not public.driver_is_dispatch_eligible(p_driver_id) then raise exception 'Driver is blocked by compliance gate'; end if;
  if not public.vehicle_is_dispatch_eligible(p_vehicle_id) then raise exception 'Vehicle is blocked by compliance gate'; end if;
  select b.service_type into v_service from public.bookings b where b.id=p_booking_id;
  select driver_share_rate into v_share_rate from public.fare_split_rules
    where service_type=v_service and is_active=true and effective_from<=now()
      and (effective_until is null or effective_until>now())
    order by effective_from desc limit 1;
  if v_share_rate is null then raise exception 'No active fare split rule configured for service type %',v_service; end if;
  select current_odometer_km into v_start_odometer from public.vehicles where id=p_vehicle_id;
  update public.vehicles set status='assigned' where id=p_vehicle_id and status='available';
  if not found then raise exception 'Vehicle is no longer available'; end if;
  insert into public.trips(booking_id,driver_id,vehicle_id,payment_method,driver_share_rate,start_odometer_km)
    select id,p_driver_id,p_vehicle_id,payment_method,v_share_rate,v_start_odometer
    from public.bookings where id=p_booking_id
    returning id into v_trip_id;
  update public.bookings set status='assigned' where id=p_booking_id;
  insert into public.trip_status_events(trip_id,from_status,to_status,note,changed_by)
    values(v_trip_id,null,'assigned','Assigned after server-side compliance validation',auth.uid());
  return v_trip_id;
end;
$$;

-- Atomic trip settlement. driver_share_rate must be set by an authorized pricing/configuration process.
create or replace function public.complete_trip_and_settle(
  p_trip_id uuid,p_final_gross_fare numeric,p_end_odometer_km numeric,p_idempotency_key text
) returns uuid language plpgsql security definer set search_path = public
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

-- Stock receiving/issue is transactionally recorded through this function.
create or replace function public.issue_requisition_stock(p_requisition_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare r record; v_po uuid; v_po_number text;
begin
  if not public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]) then
    raise exception 'Not authorized to issue stock';
  end if;
  perform 1 from public.maintenance_requisitions where id=p_requisition_id and status in ('draft','submitted') for update;
  if not found then raise exception 'Requisition unavailable'; end if;
  for r in
    select ri.*,ii.quantity_on_hand,ii.reorder_threshold,ii.default_supplier_id,ii.sku,ii.name,ii.unit_cost
    from public.requisition_items ri join public.inventory_items ii on ii.id=ri.inventory_item_id
    where ri.requisition_id=p_requisition_id for update of ii
  loop
    if r.quantity_on_hand < r.quantity then raise exception 'Insufficient stock for SKU %',r.sku; end if;
    update public.inventory_items set quantity_on_hand=quantity_on_hand-r.quantity,updated_at=now() where id=r.inventory_item_id;
    update public.requisition_items set issued_quantity=quantity where id=r.id;
    insert into public.stock_movements(inventory_item_id,movement_type,quantity_delta,requisition_id,notes,created_by)
      values(r.inventory_item_id,'requisition_issue',-r.quantity,p_requisition_id,'Issued for vehicle maintenance',auth.uid());
    if (r.quantity_on_hand-r.quantity) <= r.reorder_threshold then
      select id into v_po from public.purchase_orders
        where status='draft' and supplier_id is not distinct from r.default_supplier_id limit 1 for update;
      if v_po is null then
        v_po_number := 'T9PO-'||to_char(now(),'YYYYMMDDHH24MISS')||'-'||substr(gen_random_uuid()::text,1,6);
        insert into public.purchase_orders(po_number,supplier_id,requested_by)
          values(v_po_number,r.default_supplier_id,auth.uid()) returning id into v_po;
      end if;
      if not exists(select 1 from public.purchase_order_items where purchase_order_id=v_po and inventory_item_id=r.inventory_item_id) then
        insert into public.purchase_order_items(purchase_order_id,inventory_item_id,quantity,unit_cost)
          values(v_po,r.inventory_item_id,greatest(r.reorder_threshold*2-(r.quantity_on_hand-r.quantity),1),r.unit_cost);
      end if;
      insert into public.integration_logs(direction,source_team,target_team,event_type,idempotency_key,payload)
      values('outbound','team9','team6','inventory.reorder.requested',
        'team6-reorder-'||v_po::text||'-'||r.inventory_item_id::text,
        jsonb_build_object('purchase_order_id',v_po,'sku',r.sku,'item_name',r.name,
          'supplier_id',r.default_supplier_id,'trigger','reorder_threshold_reached'));
    end if;
  end loop;
  update public.maintenance_requisitions set status='issued' where id=p_requisition_id;
end;
$$;

-- One-call grounding workflow: create requisition, issue stock, trigger reorder outbox, and ground vehicle atomically.
create or replace function public.ground_vehicle_with_requisition(
  p_vehicle_id uuid,p_reason text,p_parts jsonb
) returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_req_id uuid;
  v_req_no text;
  v_part jsonb;
begin
  if not public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]) then
    raise exception 'Not authorized to ground vehicle';
  end if;
  if coalesce(trim(p_reason),'')='' then raise exception 'Grounding reason is required'; end if;
  if jsonb_typeof(p_parts)<>'array' or jsonb_array_length(p_parts)=0 then
    raise exception 'At least one required part must be supplied';
  end if;
  perform 1 from public.vehicles where id=p_vehicle_id and status not in ('inactive','grounded') for update;
  if not found then raise exception 'Vehicle unavailable or already grounded'; end if;

  v_req_no := 'T9MR-'||to_char(now(),'YYYYMMDDHH24MISS')||'-'||substr(gen_random_uuid()::text,1,6);
  insert into public.maintenance_requisitions(requisition_number,vehicle_id,reason,status,requested_by)
    values(v_req_no,p_vehicle_id,p_reason,'submitted',auth.uid()) returning id into v_req_id;

  for v_part in select value from jsonb_array_elements(p_parts)
  loop
    insert into public.requisition_items(requisition_id,inventory_item_id,quantity)
      values(v_req_id,(v_part->>'inventory_item_id')::uuid,(v_part->>'quantity')::numeric);
  end loop;

  perform public.issue_requisition_stock(v_req_id);
  update public.vehicles set status='grounded' where id=p_vehicle_id;
  insert into public.activity_logs(actor_id,action,entity_type,entity_id,description,metadata)
    values(auth.uid(),'vehicle.grounded','vehicle',p_vehicle_id,'Vehicle grounded and parts requisition issued',
      jsonb_build_object('requisition_id',v_req_id,'reason',p_reason));
  return v_req_id;
end;
$$;

-- RLS enabled on all application tables.
do $$
declare t text;
begin
  foreach t in array array[
    'profiles','role_permissions','drivers','driver_documents','driver_payout_accounts','fare_split_rules',
    'vehicles','vehicle_documents','vehicle_odometer_logs','bookings','trips','trip_status_events',
    'driver_wallets','wallet_transactions','trip_settlements','fuel_logs','suppliers','inventory_items',
    'maintenance_requisitions','requisition_items','purchase_orders','purchase_order_items',
    'stock_movements','integration_logs','activity_logs','report_exports'
  ] loop
    execute format('alter table public.%I enable row level security',t);
  end loop;
end $$;

-- Authenticated Team 9 staff can read operational data; writes are role-scoped.
create policy "profiles read team9" on public.profiles for select to authenticated
  using (id=auth.uid() or public.current_team9_role()='administrator');
create policy "profiles admin update" on public.profiles for update to authenticated
  using (public.current_team9_role()='administrator') with check (public.current_team9_role()='administrator');
create policy "role permissions read staff" on public.role_permissions for select to authenticated
  using (public.current_team9_role() is not null);
create policy "fare split rules read staff" on public.fare_split_rules for select to authenticated
  using (public.current_team9_role() is not null);
create policy "fare split rules admin manage" on public.fare_split_rules for all to authenticated
  using (public.current_team9_role()='administrator') with check (public.current_team9_role()='administrator');

create policy "drivers read staff" on public.drivers for select to authenticated
  using (public.current_team9_role() is not null);
create policy "drivers manage admin dispatcher" on public.drivers for all to authenticated
  using (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]));
create policy "driver docs read staff" on public.driver_documents for select to authenticated
  using (public.current_team9_role() is not null);
create policy "driver docs manage admin" on public.driver_documents for all to authenticated
  using (public.current_team9_role()='administrator') with check (public.current_team9_role()='administrator');
create policy "payout accounts read admin owner" on public.driver_payout_accounts for select to authenticated
  using (public.current_team9_role()='administrator');
create policy "payout accounts admin manage" on public.driver_payout_accounts for all to authenticated
  using (public.current_team9_role()='administrator') with check (public.current_team9_role()='administrator');

create policy "vehicles read staff" on public.vehicles for select to authenticated using (public.current_team9_role() is not null);
create policy "vehicles manage admin dispatcher" on public.vehicles for all to authenticated
  using (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]));
create policy "vehicle docs read staff" on public.vehicle_documents for select to authenticated using (public.current_team9_role() is not null);
create policy "vehicle docs admin manage" on public.vehicle_documents for all to authenticated
  using (public.current_team9_role()='administrator') with check (public.current_team9_role()='administrator');

create policy "bookings read staff" on public.bookings for select to authenticated using (public.current_team9_role() is not null);
-- Booking/trip writes are intentionally performed through trusted inbound handlers and RPCs,
-- not unrestricted browser table mutations.
create policy "trips read staff" on public.trips for select to authenticated using (public.current_team9_role() is not null);
create policy "trip events read staff" on public.trip_status_events for select to authenticated using (public.current_team9_role() is not null);

create policy "wallets admin dispatcher read" on public.driver_wallets for select to authenticated
  using (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]));
create policy "wallet txn admin read" on public.wallet_transactions for select to authenticated
  using (public.current_team9_role()='administrator');
create policy "settlements admin dispatcher read" on public.trip_settlements for select to authenticated
  using (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]));

create policy "fuel read staff" on public.fuel_logs for select to authenticated using (public.current_team9_role() is not null);
create policy "fuel manage admin dispatcher" on public.fuel_logs for all to authenticated
  using (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]));

create policy "suppliers read staff" on public.suppliers for select to authenticated using (public.current_team9_role() is not null);
create policy "suppliers manage store admin" on public.suppliers for all to authenticated
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]));
create policy "inventory read staff" on public.inventory_items for select to authenticated using (public.current_team9_role() is not null);
create policy "inventory manage store admin" on public.inventory_items for all to authenticated
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]));
create policy "requisitions read staff" on public.maintenance_requisitions for select to authenticated using (public.current_team9_role() is not null);
create policy "requisitions manage store admin" on public.maintenance_requisitions for all to authenticated
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]));
create policy "req items read staff" on public.requisition_items for select to authenticated using (public.current_team9_role() is not null);
create policy "req items manage store admin" on public.requisition_items for all to authenticated
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]));
create policy "PO read staff" on public.purchase_orders for select to authenticated using (public.current_team9_role() is not null);
create policy "PO manage store admin" on public.purchase_orders for all to authenticated
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]));
create policy "PO items read staff" on public.purchase_order_items for select to authenticated using (public.current_team9_role() is not null);
create policy "PO items manage store admin" on public.purchase_order_items for all to authenticated
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]));
create policy "stock movements read staff" on public.stock_movements for select to authenticated using (public.current_team9_role() is not null);

create policy "integration logs admin read" on public.integration_logs for select to authenticated
  using (public.current_team9_role()='administrator');
create policy "activity logs admin auditor read" on public.activity_logs for select to authenticated
  using (public.has_team9_role(array['administrator','fleet_auditor']::public.team9_role[]));
create policy "report exports read staff" on public.report_exports for select to authenticated
  using (requested_by=auth.uid() or public.current_team9_role()='administrator' or public.current_team9_role()='fleet_auditor');

-- Restrict RPC execution to authenticated clients. SECURITY DEFINER functions still perform role checks.
revoke all on function public.assign_booking(uuid,uuid,uuid) from public;
grant execute on function public.assign_booking(uuid,uuid,uuid) to authenticated;
revoke all on function public.complete_trip_and_settle(uuid,numeric,numeric,text) from public;
grant execute on function public.complete_trip_and_settle(uuid,numeric,numeric,text) to authenticated;
revoke all on function public.issue_requisition_stock(uuid) from public;
grant execute on function public.issue_requisition_stock(uuid) to authenticated;
revoke all on function public.ground_vehicle_with_requisition(uuid,text,jsonb) from public;
grant execute on function public.ground_vehicle_with_requisition(uuid,text,jsonb) to authenticated;
grant execute on function public.driver_is_dispatch_eligible(uuid) to authenticated;
grant execute on function public.vehicle_is_dispatch_eligible(uuid) to authenticated;

-- Demo seed data (synthetic records; replace with authorized real records).
insert into public.drivers(driver_code,first_name,last_name,mobile_number,lto_license_number,lto_dl_codes,license_valid_until,ltfrb_accreditation_number,status,passenger_rating,total_trips)
values
('DRV-0001','Miguel','Santos','09171230001','N01-23-456789',array['B','B1']::text[],current_date+interval '18 months','LTFRB-DRV-001','qualified',4.85,326),
('DRV-0002','Angela','Reyes','09171230002','N02-23-456790',array['B','B1']::text[],current_date+interval '14 months','LTFRB-DRV-002','qualified',4.92,481),
('DRV-0003','Carlo','Dela Cruz','09171230003','N03-23-456791',array['B']::text[],current_date-interval '2 days','LTFRB-DRV-003','suspended',4.50,89);

insert into public.driver_documents(driver_id,document_type,document_number,issued_at,valid_until,is_verified)
select d.id,x.doc,x.num,current_date-interval '6 months',current_date+interval '1 year',true
from public.drivers d cross join (values
('ltfrb_driver_accreditation'::public.document_type,'LTFRB-ACC-DEMO'),
('nbi_clearance'::public.document_type,'NBI-DEMO'),
('drug_test'::public.document_type,'DT-DEMO')
) x(doc,num) where d.driver_code in ('DRV-0001','DRV-0002');

insert into public.driver_documents(driver_id,document_type,document_number,issued_at,valid_until,is_verified)
select id,'ltfrb_driver_accreditation','LTFRB-ACC-003',current_date-interval '1 year',current_date-interval '1 day',true
from public.drivers where driver_code='DRV-0003';

insert into public.vehicles(vehicle_code,make,model,model_year,plate_number,vehicle_class,service_tier,seating_capacity,ownership_type,status,current_odometer_km)
values
('VH-0001','Toyota','Vios',2023,'NAB-1234','Sedan','City Ride',4,'operator_owned','available',28450.0),
('VH-0002','Mitsubishi','Mirage G4',2022,'NCD-5678','Sedan','City Ride',4,'independent_partner','available',41200.0),
('VH-0003','Toyota','Avanza',2024,'NEF-9012','MPV','Airport / Group',6,'boundary','available',15800.0);

insert into public.vehicle_documents(vehicle_id,document_type,document_number,issued_at,valid_until,is_verified)
select v.id,x.doc,x.num,current_date-interval '6 months',current_date+interval '1 year',true
from public.vehicles v cross join (values
('lto_or'::public.document_type,'OR-DEMO'),('lto_cr'::public.document_type,'CR-DEMO'),
('mvir'::public.document_type,'MVIR-DEMO'),('pami_ctpl'::public.document_type,'PAMI-CTPL-DEMO'),
('ltfrb_pa_cpc'::public.document_type,'PA-CPC-DEMO')
) x(doc,num);

insert into public.driver_wallets(driver_id,earned_payout_balance,prepaid_load_balance)
select id,2500.00,800.00 from public.drivers where driver_code in ('DRV-0001','DRV-0002');

insert into public.driver_payout_accounts(driver_id,method,account_name,account_number_masked,is_primary)
select id,'gcash','Demo Driver','09******001',true from public.drivers where driver_code='DRV-0001';
insert into public.driver_payout_accounts(driver_id,method,account_name,account_number_masked,is_primary)
select id,'maya','Demo Driver','09******002',true from public.drivers where driver_code='DRV-0002';

insert into public.suppliers(supplier_code,name,contact_person,mobile_number,address)
values
('SUP-001','Metro Auto Parts Trading','Demo Contact','09170001111','Quezon City, Metro Manila'),
('SUP-002','North Metro Tire & Battery','Demo Contact','09170002222','Caloocan City, Metro Manila');

insert into public.inventory_items(sku,name,description,unit,quantity_on_hand,reorder_threshold,default_supplier_id,unit_cost)
select 'OIL-5W30','5W-30 Engine Oil','Passenger vehicle engine oil','bottle',18,8,s.id,420.00 from public.suppliers s where s.supplier_code='SUP-001';
insert into public.inventory_items(sku,name,description,unit,quantity_on_hand,reorder_threshold,default_supplier_id,unit_cost)
select 'TIRE-15','15-inch Tire','Passenger vehicle replacement tire','piece',6,4,s.id,3200.00 from public.suppliers s where s.supplier_code='SUP-002';
insert into public.inventory_items(sku,name,description,unit,quantity_on_hand,reorder_threshold,default_supplier_id,unit_cost)
select 'BP-SEDAN','Sedan Brake Pad Set','Front brake pad set','set',5,3,s.id,1850.00 from public.suppliers s where s.supplier_code='SUP-001';
insert into public.inventory_items(sku,name,description,unit,quantity_on_hand,reorder_threshold,default_supplier_id,unit_cost)
select 'CAB-FILTER','Cabin Air Filter','Cabin filter for sedan/MPV','piece',12,5,s.id,550.00 from public.suppliers s where s.supplier_code='SUP-001';

insert into public.bookings(team10_booking_id,service_type,pickup_label,dropoff_label,passenger_reference,payment_method,quoted_fare,status)
values
('T10-DEMO-0001','airport_transfer','SM Fairview, Quezon City','NAIA Terminal 3, Pasay City','PASSENGER-DEMO-001','gcash',1250.00,'queued'),
('T10-DEMO-0002','city_ride','Trinoma, Quezon City','Eastwood City, Quezon City','PASSENGER-DEMO-002','cash',420.00,'new'),
('T10-DEMO-0003','city_ride','Monumento, Caloocan City','SM North EDSA, Quezon City','PASSENGER-DEMO-003','card',350.00,'new');

commit;

-- Production follow-up checklist:
-- 1) Add authenticated-user provisioning trigger / trusted admin invitation workflow for profiles.
-- 2) Refine RLS policies per deployment roles and add write policies for trip events/odometer logs as required.
-- 3) Configure approved fare_split_rules for every service_type before dispatch can assign trips.
-- 4) Add explicit trip status transition RPCs for en_route/arrived/onboard/in_progress/cancel/no-show.
-- 5) Verify whether NBI/Police and drug-test validity periods are mandated by the client's adopted policy.
-- 6) Configure private Storage buckets, Edge Function secrets, Team 5/6/10 schemas, retry worker and acknowledgements.
-- 7) Test all policies and RPCs with each role in a staging Supabase project before production.

-- =====================================================================
-- OPERATIONAL PATCH: Fare Split Seeds, Auth Profile Trigger & Trip RPCs
-- =====================================================================
begin;

-- 1. Seed default Hirna fare split rules
insert into public.fare_split_rules (service_type, driver_share_rate, is_active)
values
  ('city_ride', 0.8500, true),
  ('airport_transfer', 0.8500, true),
  ('intercity', 0.8500, true),
  ('parcel_delivery', 0.8500, true),
  ('metered_taxi', 0.9500, true);

-- 2. Auto-create a profile row when a user is created in Supabase Auth
create or replace function public.handle_new_auth_user()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, email, role)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
    new.email,
    coalesce((new.raw_user_meta_data->>'role')::public.team9_role, 'operational_dispatcher')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();

-- 3. RPC to advance active trip statuses
create or replace function public.advance_trip_status(
  p_trip_id uuid,
  p_next_status public.trip_status,
  p_note text default null
)
returns void language plpgsql security definer set search_path = public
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

grant execute on function public.advance_trip_status(uuid, public.trip_status, text) to authenticated;

-- 4. RPC for the "+ Simulate Team 10 Booking" capstone demo trigger
create or replace function public.simulate_team10_booking(
  p_service_type public.service_type,
  p_pickup_label text,
  p_dropoff_label text,
  p_payment_method public.payment_method,
  p_quoted_fare numeric
)
returns uuid language plpgsql security definer set search_path = public
as $$
declare
  v_booking_id uuid;
  v_ext_id text;
begin
  if not public.has_team9_role(array['administrator','operational_dispatcher']::public.team9_role[]) then
    raise exception 'Not authorized to simulate bookings';
  end if;

  v_ext_id := 'T10-LIVE-' || to_char(now(), 'HH24MISS') || '-' || substr(gen_random_uuid()::text, 1, 4);

  insert into public.bookings (
    team10_booking_id, service_type, pickup_label, dropoff_label,
    passenger_reference, payment_method, quoted_fare, status
  )
  values (
    v_ext_id, p_service_type, p_pickup_label, p_dropoff_label,
    'PASSENGER-' || substr(gen_random_uuid()::text, 1, 6), p_payment_method, p_quoted_fare, 'new'
  )
  returning id into v_booking_id;

  insert into public.integration_logs (
    direction, source_team, target_team, event_type, idempotency_key, external_reference, status, payload
  )
  values (
    'inbound', 'team10', 'team9', 'booking.created',
    'sim-' || v_ext_id, v_ext_id, 'received',
    jsonb_build_object('booking_id', v_booking_id, 'service_type', p_service_type, 'quoted_fare', p_quoted_fare, 'simulated', true)
  );

  return v_booking_id;
end;
$$;

grant execute on function public.simulate_team10_booking(public.service_type, text, text, public.payment_method, numeric) to authenticated;

commit;
