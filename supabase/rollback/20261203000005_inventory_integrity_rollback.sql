-- Restores privileges, policies and the issue function (bringing back the low-stock bug) and removes
-- the two new functions. Not restored: stock_movements.request_id stays, with its data.
begin;

-- Revoking at table level also clears the column grants.
revoke insert, update on public.inventory_items, public.requisition_items from authenticated;
grant insert, update, delete on public.inventory_items to authenticated;
grant insert, update on public.requisition_items to authenticated;
alter policy "requisitions manage store admin" on public.maintenance_requisitions
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]));
alter policy "req items manage store admin" on public.requisition_items
  using (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]))
  with check (public.has_team9_role(array['administrator','store_keeper']::public.team9_role[]));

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

drop function public.receive_stock(uuid,numeric,uuid,uuid,text);
drop function public.adjust_stock(uuid,numeric,text,uuid);

commit;
