-- MODAS SOPHIE POS | Migración 0033: arreglo entrega con envío (fase 3, 2026-12-18)
-- sales_check exige total = subtotal - descuento + recargo: la venta del
-- pedido lleva subtotal = total (productos + envío); el desglose queda en la nota.

-- ===== 8. Entregar con envío en la venta (recrea la de 0030) =====
create or replace function public.set_online_order_status(p_order uuid, p_status text)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  o public.online_orders%rowtype; it record; pay record;
  v_paid numeric; v_balance numeric; v_branch uuid; v_customer uuid;
  v_sale uuid; v_ticket integer; v_item_id uuid; v_cost numeric; v_known boolean;
  v_method uuid; v_kind text;
begin
  select * into o from public.online_orders where id = p_order for update;
  if not found or (select auth.uid()) is null
     or not private.has_business_access(o.business_id) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if p_status not in ('enviado','entregado','cancelado') then
    raise exception 'Estado no válido';
  end if;
  if o.status in ('entregado','cancelado') then
    raise exception 'Este pedido ya está % y no se puede cambiar', o.status;
  end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.online_order_payments where order_id = o.id;
  v_balance := o.total - v_paid;

  if p_status = 'cancelado' then
    for it in select * from public.online_order_items where order_id = o.id loop
      perform private.online_stock_move(it.branch_id, it.variant_id, it.qty,
        'online_release_in', 'Pedido cancelado ' || o.folio);
    end loop;
    update public.online_orders
      set status = 'cancelado', expires_at = null, updated_at = now() where id = o.id;
    perform private.audit('online_cancel', 'online_orders', o.id, o.business_id, null,
      jsonb_build_object('folio', o.folio, 'paid', v_paid));
    return jsonb_build_object('status', 'cancelado', 'paid', v_paid, 'balance', v_balance);
  end if;

  if p_status = 'enviado' then
    update public.online_orders
      set status = 'enviado', updated_at = now() where id = o.id;
    perform private.audit('online_shipped', 'online_orders', o.id, o.business_id, null,
      jsonb_build_object('folio', o.folio));
    return jsonb_build_object('status', 'enviado', 'paid', v_paid, 'balance', v_balance);
  end if;

  -- Entregado: venta real sin caja en Principal, sin volver a descontar
  -- stock (ya se descontó al reservar). Los abonos son los pagos de la
  -- venta; el saldo queda a crédito del cliente.
  select id into v_branch from public.branches
    where business_id = o.business_id and is_active
    order by (name = 'Principal') desc, created_at limit 1;
  if v_branch is null then raise exception 'No hay sucursal activa para registrar la venta'; end if;

  select id into v_customer from public.customers
    where business_id = o.business_id and branch_id = v_branch
      and regexp_replace(phone, '[^0-9]', '', 'g') = o.customer_phone and is_active
    order by created_at limit 1;
  if v_customer is null then
    insert into public.customers (business_id, branch_id, name, phone, notes)
    values (o.business_id, v_branch, o.customer_name, o.customer_phone,
            left('Cliente de pedido en línea ' || o.folio ||
              case when o.delivery_address <> ''
                   then '. Dirección: ' || o.delivery_address ||
                        case when o.delivery_reference <> ''
                             then ' (' || o.delivery_reference || ')' else '' end
                   else '' end, 300))
    returning id into v_customer;
  elsif o.delivery_address <> '' then
    -- Guarda la dirección en la ficha si aún no la tenía anotada.
    update public.customers
      set notes = left(trim(notes || ' Dirección: ' || o.delivery_address ||
            case when o.delivery_reference <> ''
                 then ' (' || o.delivery_reference || ')' else '' end), 300)
      where id = v_customer
        and position(o.delivery_address in coalesce(notes, '')) = 0;
  end if;

  insert into public.branch_counters (branch_id, last_ticket) values (v_branch, 1)
    on conflict (branch_id) do update
      set last_ticket = public.branch_counters.last_ticket + 1
    returning last_ticket into v_ticket;

  insert into public.sales
    (business_id, branch_id, session_id, cashier_id, customer_id, ticket_no,
     kind, subtotal, discount, total, paid_amount, credit_amount, note)
  values (o.business_id, v_branch, null, (select auth.uid()), v_customer, v_ticket,
          'normal', o.total, 0, o.total, v_paid, v_balance,
          left('Pedido en línea ' || o.folio ||
            case when o.delivery_fee > 0
                 then ' · Envío $' || trim(to_char(o.delivery_fee, 'FM999999990.00'))
                 else '' end, 300))
  returning id into v_sale;

  for it in select * from public.online_order_items where order_id = o.id loop
    insert into public.sale_items
      (sale_id, business_id, branch_id, variant_id, description, quantity,
       unit_price, discount, line_total)
    values (v_sale, o.business_id, v_branch, it.variant_id,
            left(it.product_name ||
              case when it.variant_label <> '' then ' ' || replace(it.variant_label, ' · ', ' ') else '' end, 200),
            it.qty, it.unit_price, 0, round(it.qty * it.unit_price, 2))
    returning id into v_item_id;
    select c.cost_price, true into v_cost, v_known from public.variant_costs c
      where c.variant_id = it.variant_id and c.business_id = o.business_id;
    if not found then v_cost := 0; v_known := false; end if;
    insert into public.sale_item_costs (sale_item_id, business_id, unit_cost, cost_known)
    values (v_item_id, o.business_id, v_cost, v_known);
  end loop;

  for pay in select * from public.online_order_payments where order_id = o.id loop
    v_kind := case pay.method when 'efectivo' then 'cash'
                              when 'tarjeta' then 'card' else 'transfer' end;
    select id into v_method from public.payment_methods
      where business_id = o.business_id and kind = v_kind and is_active
      order by created_at limit 1;
    if v_method is null then
      raise exception 'No hay método de pago activo para registrar el abono de %', pay.method;
    end if;
    insert into public.sale_payments
      (sale_id, business_id, branch_id, payment_method_id, amount)
    values (v_sale, o.business_id, v_branch, v_method, pay.amount);
  end loop;

  if v_balance > 0 then
    insert into public.credits
      (sale_id, business_id, branch_id, customer_id, original_amount, balance)
    values (v_sale, o.business_id, v_branch, v_customer, v_balance, v_balance);
  end if;

  update public.online_orders
    set status = 'entregado', sale_id = v_sale, expires_at = null, updated_at = now()
    where id = o.id;
  perform private.audit('online_delivered', 'online_orders', o.id, o.business_id, v_branch,
    jsonb_build_object('folio', o.folio, 'sale_id', v_sale, 'ticket', v_ticket,
                       'total', o.total, 'paid', v_paid, 'credit', v_balance));
  return jsonb_build_object('status', 'entregado', 'sale_id', v_sale,
                            'ticket_no', v_ticket, 'paid', v_paid, 'balance', v_balance);
end;
$$;
revoke all on function public.set_online_order_status(uuid, text) from public;
grant execute on function public.set_online_order_status(uuid, text) to authenticated;
