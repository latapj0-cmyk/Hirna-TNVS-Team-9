-- Purpose: stock quantities change only together with a stock movement; fixes the repeated low-stock bug.
-- NOT YET APPLIED: requires owner approval. Requires 000003. No payment dependency.
-- Changes: stock_movements.request_id; column privileges on inventory_items and requisition_items;
-- two write policies; new receive_stock(), adjust_stock(); new body for issue_requisition_stock().
-- Rollback: supabase/rollback/20261203000005_inventory_integrity_rollback.sql
begin;

do $$ begin
  if not (exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'drivers manage admin')) then raise exception 'Apply 20261203000003 first'; end if;
end $$;

alter table public.stock_movements add column request_id uuid unique;

-- Quantities change only inside functions that also write a movement.
revoke insert, update, delete on public.inventory_items from authenticated;
grant insert (sku, name, description, unit, reorder_threshold, default_supplier_id, unit_cost),
      update (sku, name, description, reorder_threshold, default_supplier_id, unit_cost)
  on public.inventory_items to authenticated;

-- A requisition becomes 'issued' only through issue_requisition_stock(), and is then immutable.
revoke insert, update on public.requisition_items from authenticated;
grant insert (requisition_id, inventory_item_id, quantity), update (inventory_item_id, quantity)
  on public.requisition_items to authenticated;
alter policy "requisitions manage store admin" on public.maintenance_requisitions
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]) and status <> 'issued')
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]) and status <> 'issued');
alter policy "req items manage store admin" on public.requisition_items
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[])
    and exists (select 1 from public.maintenance_requisitions m where m.id = requisition_id and m.status in ('draft','submitted')))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[])
    and exists (select 1 from public.maintenance_requisitions m where m.id = requisition_id and m.status in ('draft','submitted')));

create function public.receive_stock(
  p_inventory_item_id uuid, p_quantity numeric, p_request_id uuid,
  p_purchase_order_id uuid default null, p_notes text default null
) returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare m public.stock_movements%rowtype; po public.purchase_orders%rowtype; v_ordered numeric; v_received numeric; v_id uuid;
begin
  if not public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]) then
    raise exception 'Not authorized to receive stock';
  end if;
  if p_request_id is null then raise exception 'A request id is required'; end if;
  if p_quantity is null or p_quantity <= 0 or p_quantity <> round(p_quantity, 2) then raise exception 'Invalid quantity'; end if;
  perform 1 from public.inventory_items where id = p_inventory_item_id for update;
  if not found then raise exception 'Inventory item not found'; end if;

  select * into m from public.stock_movements where request_id = p_request_id;
  if found then
    if m.inventory_item_id <> p_inventory_item_id or m.quantity_delta <> p_quantity then
      raise exception 'Request id was already used for a different change';
    end if;
    return m.id;
  end if;

  if p_purchase_order_id is null then
    if coalesce(trim(p_notes), '') = '' then raise exception 'A note is required for a receipt without a purchase order'; end if;
  else
    select * into po from public.purchase_orders where id = p_purchase_order_id for update;
    if not found or po.status not in ('submitted_to_team6','acknowledged','partially_received') then
      raise exception 'Purchase order is not open for receiving';
    end if;
    select sum(quantity) into v_ordered from public.purchase_order_items
      where purchase_order_id = po.id and inventory_item_id = p_inventory_item_id;
    if v_ordered is null then raise exception 'Item is not on this purchase order'; end if;
    select coalesce(sum(quantity_delta), 0) into v_received from public.stock_movements
      where purchase_order_id = po.id and inventory_item_id = p_inventory_item_id and movement_type = 'receipt';
    if v_received + p_quantity > v_ordered then raise exception 'Receipt exceeds the ordered quantity'; end if;
  end if;

  update public.inventory_items set quantity_on_hand = quantity_on_hand + p_quantity where id = p_inventory_item_id;
  insert into public.stock_movements(inventory_item_id, movement_type, quantity_delta, purchase_order_id, notes, created_by, request_id)
  values (p_inventory_item_id, 'receipt', p_quantity, p_purchase_order_id, p_notes, auth.uid(), p_request_id)
  returning id into v_id;

  if p_purchase_order_id is not null then
    update public.purchase_orders set status = case when exists (
        select 1 from public.purchase_order_items i where i.purchase_order_id = po.id and i.quantity > coalesce((
          select sum(s.quantity_delta) from public.stock_movements s
          where s.purchase_order_id = po.id and s.inventory_item_id = i.inventory_item_id and s.movement_type = 'receipt'), 0))
      then 'partially_received' else 'received' end::public.purchase_order_status
    where id = po.id;
  end if;
  insert into public.activity_logs(actor_id, action, entity_type, entity_id, description, metadata)
  values (auth.uid(), 'stock.received', 'inventory_item', p_inventory_item_id, 'Stock received',
    jsonb_build_object('movement_id', v_id, 'quantity', p_quantity, 'purchase_order_id', p_purchase_order_id));
  return v_id;
end;
$$;

create function public.adjust_stock(p_inventory_item_id uuid, p_quantity_delta numeric, p_reason text, p_request_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp
as $$
declare m public.stock_movements%rowtype; v_before numeric(12,2); v_id uuid;
begin
  if not public.has_team9_role(array['administrator']::public.team9_role[]) then
    raise exception 'Not authorized to adjust stock';
  end if;
  if p_request_id is null then raise exception 'A request id is required'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'A reason is required'; end if;
  if p_quantity_delta is null or p_quantity_delta = 0 or p_quantity_delta <> round(p_quantity_delta, 2) then
    raise exception 'Invalid quantity';
  end if;
  select quantity_on_hand into v_before from public.inventory_items where id = p_inventory_item_id for update;
  if not found then raise exception 'Inventory item not found'; end if;

  select * into m from public.stock_movements where request_id = p_request_id;
  if found then
    if m.inventory_item_id <> p_inventory_item_id or m.quantity_delta <> p_quantity_delta then
      raise exception 'Request id was already used for a different change';
    end if;
    return m.id;
  end if;
  if v_before + p_quantity_delta < 0 then raise exception 'Adjustment would make stock negative'; end if;

  update public.inventory_items set quantity_on_hand = quantity_on_hand + p_quantity_delta where id = p_inventory_item_id;
  insert into public.stock_movements(inventory_item_id, movement_type, quantity_delta, notes, created_by, request_id)
  values (p_inventory_item_id, 'adjustment', p_quantity_delta, p_reason, auth.uid(), p_request_id)
  returning id into v_id;
  insert into public.activity_logs(actor_id, action, entity_type, entity_id, description, metadata)
  values (auth.uid(), 'stock.adjusted', 'inventory_item', p_inventory_item_id, 'Stock adjusted',
    jsonb_build_object('movement_id', v_id, 'previous', v_before, 'delta', p_quantity_delta, 'reason', p_reason));
  return v_id;
end;
$$;

-- Bug fix only: a part already below threshold reused the reorder idempotency key, so the unique
-- violation aborted every later issue of that part (and any vehicle grounding that needed it).
create or replace function public.issue_requisition_stock(p_requisition_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp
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
    where ri.requisition_id=p_requisition_id order by ri.inventory_item_id for update of ii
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
          'supplier_id',r.default_supplier_id,'trigger','reorder_threshold_reached'))
      on conflict (idempotency_key) do nothing;
    end if;
  end loop;
  update public.maintenance_requisitions set status='issued' where id=p_requisition_id;
end;
$$;

revoke execute on function public.receive_stock(uuid,numeric,uuid,uuid,text), public.adjust_stock(uuid,numeric,text,uuid)
  from public, anon, authenticated;
grant execute on function public.receive_stock(uuid,numeric,uuid,uuid,text), public.adjust_stock(uuid,numeric,text,uuid)
  to authenticated;

commit;
