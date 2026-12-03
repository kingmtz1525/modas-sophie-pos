-- MODAS SOPHIE POS | Migración 0010: cambios, eliminación de productos y fechas locales (AUD-11, AUD-25, AUD-29, AUD-74)
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta nueva,
-- pega todo este archivo y pulsa Run. No borra ningún dato existente.
--
-- Qué corrige:
-- 1. AUD-25: delete_product ya no bloquea por el movimiento 'initial' que se
--    crea automáticamente al dar de alta una variante con existencias. Antes un
--    producto comprado con stock pero sin ventas/compras/traspasos reales era
--    imposible de eliminar. Los movimientos reales (compras, ventas, ajustes,
--    traspasos) siguen bloqueando la eliminación.
-- 2. AUD-11: create_exchange ahora devuelve la diferencia a pagar como dato
--    estructurado (DETAIL = 'amount_due=123.45') además del mensaje, para que
--    la app ya no tenga que adivinar el importe con una expresión regular.
--    También rechaza cambios sobre ventas canceladas y se protege contra
--    división por cero (AUD-74).
-- 3. AUD-29: las fechas por defecto de compras, gastos y gastos de caja se
--    calculan en hora de Ciudad de México (antes en UTC), para que un gasto
--    registrado después de las 18:00 no quede fechado al día siguiente.

-- ===== 1. delete_product: ignorar movimientos 'initial' =====
create or replace function public.delete_product(p_business uuid, p_product uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
  v_ids uuid[];
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select name into v_name from public.products where id = p_product and business_id = p_business;
  if v_name is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select coalesce(array_agg(id), '{}'::uuid[]) into v_ids
    from public.product_variants where product_id = p_product and business_id = p_business;
  if exists (select 1 from public.sale_items where variant_id = any(v_ids) and business_id = p_business) then
    raise exception 'Este producto ya tiene ventas registradas y no se puede eliminar. Desactívalo para que ya no se venda.';
  end if;
  if exists (select 1 from public.sale_exchanges
             where (original_variant_id = any(v_ids) or new_variant_id = any(v_ids)) and business_id = p_business) then
    raise exception 'Este producto ya tiene cambios registrados y no se puede eliminar. Desactívalo para que ya no se venda.';
  end if;
  if exists (select 1 from public.purchase_items where variant_id = any(v_ids) and business_id = p_business) then
    raise exception 'Este producto ya tiene compras registradas y no se puede eliminar. Desactívalo para que ya no se venda.';
  end if;
  if exists (select 1 from public.inventory_movements where variant_id = any(v_ids) and business_id = p_business
             and movement_type <> 'initial') then
    raise exception 'Este producto ya tiene movimientos de inventario y no se puede eliminar. Desactívalo para que ya no se venda.';
  end if;
  if exists (select 1 from public.inventory_transfers where variant_id = any(v_ids) and business_id = p_business) then
    raise exception 'Este producto ya tiene traspasos registrados y no se puede eliminar. Desactívalo para que ya no se venda.';
  end if;
  delete from public.variant_costs where variant_id = any(v_ids) and business_id = p_business;
  delete from public.stock_levels where variant_id = any(v_ids) and business_id = p_business;
  delete from public.product_variants where product_id = p_product and business_id = p_business;
  delete from public.products where id = p_product and business_id = p_business;
  perform private.audit('delete_product', 'products', p_product, p_business, null,
    jsonb_build_object('name', v_name, 'variants', coalesce(array_length(v_ids, 1), 0)));
end;
$$;
revoke all on function public.delete_product(uuid, uuid) from public, anon;
grant execute on function public.delete_product(uuid, uuid) to authenticated;

-- ===== 2. create_exchange: diferencia estructurada + guardas =====
create or replace function public.create_exchange(p_branch uuid, p_session uuid, p_ticket integer, p_original_variant uuid, p_new_variant uuid, p_payments jsonb default '[]'::jsonb, p_key uuid default null::uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $_$
declare
  v_uid uuid := (select auth.uid()); v_biz uuid; v_allow boolean;
  ss public.cash_sessions%rowtype; sl public.sales%rowtype; si public.sale_items%rowtype; ex public.sale_exchanges%rowtype;
  v_f numeric; v_sumlt numeric; v_left integer := 0; v_orig numeric; v_new numeric; v_diff numeric;
  v_ocost numeric := 0; v_ncost numeric := 0; v_okn boolean := true; v_nkn boolean := true;
  v_pay jsonb; v_amt numeric; v_paid numeric := 0; v_msg text; v_status text; v_id uuid; v_found boolean := false;
begin
  if v_uid is null or not private.has_branch_access(p_branch) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  select b.business_id, bz.allow_exchanges into v_biz, v_allow
    from public.branches b join public.businesses bz on bz.id = b.business_id
    where b.id = p_branch and b.is_active;
  if v_biz is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if not v_allow then raise exception 'Los cambios de prendas no están habilitados para este negocio'; end if;

  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select * into ex from public.sale_exchanges where cashier_id = v_uid and idempotency_key = p_key;
    if found then
      return jsonb_build_object('exchange_id', ex.id, 'status', ex.status, 'difference', ex.difference,
                                'amount_due', ex.amount_due, 'message', ex.message);
    end if;
  end if;

  select * into ss from public.cash_sessions where id = p_session for update;
  if not found or ss.branch_id <> p_branch or ss.cashier_id <> v_uid or ss.status <> 'open' then
    raise exception 'Caja no disponible';
  end if;
  if p_new_variant is null or p_original_variant is null or p_new_variant = p_original_variant then
    raise exception 'Elige una prenda distinta a la original';
  end if;

  select * into sl from public.sales where branch_id = p_branch and ticket_no = p_ticket for update;
  if not found then raise exception 'No se encontró la venta indicada'; end if;
  if sl.status = 'cancelled' then raise exception 'La venta está cancelada'; end if;

  for si in select * from public.sale_items i where i.sale_id = sl.id and i.variant_id = p_original_variant order by i.id loop
    select qty_left into v_left from private.item_state(si.id);
    if v_left > 0 then v_found := true; exit; end if;
  end loop;
  if not v_found then raise exception 'La prenda no tiene unidades disponibles para cambio en esa venta'; end if;

  select sum(line_total) into v_sumlt from public.sale_items where sale_id = sl.id;
  v_f := sl.total / nullif(v_sumlt, 0);
  if v_f is null then raise exception 'Venta sin artículos'; end if;
  v_orig := round(si.line_total * v_f / si.quantity, 2);

  select v.sale_price into v_new from public.product_variants v join public.products p on p.id = v.product_id
    where v.id = p_new_variant and v.business_id = v_biz and v.is_active and p.is_active;
  if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  v_diff := v_new - v_orig;

  select c.unit_cost, c.cost_known into v_ocost, v_okn from public.sale_item_costs c where c.sale_item_id = si.id;
  select c.cost_price into v_ncost from public.variant_costs c where c.variant_id = p_new_variant and c.business_id = v_biz;
  if not found then v_ncost := 0; v_nkn := false; end if;

  if p_payments is null then p_payments := '[]'::jsonb; end if;
  if jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) > 10 then raise exception 'Pagos no válidos'; end if;

  if v_diff > 0 then
    v_status := 'more';
    for v_pay in select * from jsonb_array_elements(p_payments) loop
      v_amt := (v_pay->>'amount')::numeric;
      if v_amt is null or v_amt <= 0 or v_amt > 1000000000 then raise exception 'Importe de pago no válido'; end if;
      if not exists (select 1 from public.payment_methods m
                     where m.id = (v_pay->>'method_id')::uuid and m.business_id = v_biz and m.is_active) then
        raise exception 'Método de pago no válido';
      end if;
      v_paid := v_paid + round(v_amt, 2);
    end loop;
    if v_paid < v_diff then
      raise exception 'La nueva prenda tiene un costo mayor. El cliente debe pagar $% de diferencia.', to_char(v_diff, 'FM999999990.00')
        using detail = 'amount_due=' || to_char(v_diff, 'FM999999990.00');
    end if;
    if v_paid > v_diff then raise exception 'El pago excede la diferencia de $%', to_char(v_diff, 'FM999999990.00'); end if;
    v_msg := 'Cambio realizado correctamente. Se cobró la diferencia de $' || to_char(v_diff, 'FM999999990.00') || '.';
  elsif v_diff = 0 then
    v_status := 'same';
    v_msg := 'Cambio realizado correctamente. No hay diferencia por pagar.';
  else
    v_status := 'less';
    v_msg := 'Cambio realizado correctamente. No se devuelve dinero por la diferencia de precio.';
  end if;

  insert into public.sale_exchanges (business_id, branch_id, sale_id, sale_item_id, original_variant_id, new_variant_id,
      session_id, cashier_id, original_value, new_price, difference, amount_due, status, message, idempotency_key)
    values (v_biz, p_branch, sl.id, si.id, p_original_variant, p_new_variant, p_session, v_uid,
            v_orig, v_new, v_diff, greatest(v_diff, 0), v_status, v_msg, p_key)
    returning id into v_id;
  insert into public.exchange_costs (exchange_id, business_id, original_unit_cost, new_unit_cost, cost_known)
    values (v_id, v_biz, v_ocost, v_ncost, v_okn and v_nkn);

  if v_status = 'more' then
    for v_pay in select * from jsonb_array_elements(p_payments) loop
      insert into public.sale_exchange_payments (exchange_id, business_id, branch_id, payment_method_id, amount)
        values (v_id, v_biz, p_branch, (v_pay->>'method_id')::uuid, round((v_pay->>'amount')::numeric, 2));
    end loop;
  end if;

  -- Orden fijo por variante para evitar bloqueos cruzados
  if p_new_variant < p_original_variant then
    perform private.apply_stock_movement(p_branch, p_new_variant, -1, 'exchange_out', 'Cambio venta #' || sl.ticket_no, null, v_uid, null);
    perform private.apply_stock_movement(p_branch, p_original_variant, 1, 'exchange_in', 'Cambio venta #' || sl.ticket_no, null, v_uid, null);
  else
    perform private.apply_stock_movement(p_branch, p_original_variant, 1, 'exchange_in', 'Cambio venta #' || sl.ticket_no, null, v_uid, null);
    perform private.apply_stock_movement(p_branch, p_new_variant, -1, 'exchange_out', 'Cambio venta #' || sl.ticket_no, null, v_uid, null);
  end if;

  perform private.audit('exchange', 'sale_exchanges', v_id, v_biz, p_branch,
    jsonb_build_object('sale_id', sl.id, 'ticket', sl.ticket_no, 'original_variant', p_original_variant,
                       'new_variant', p_new_variant, 'difference', v_diff, 'status', v_status));
  return jsonb_build_object('exchange_id', v_id, 'status', v_status, 'difference', v_diff,
                            'amount_due', greatest(v_diff, 0), 'message', v_msg);
end;
$_$;

-- ===== 3. Fechas por defecto en hora de Ciudad de México (AUD-29) =====
-- create_purchase: fecha de compra por defecto
create or replace function public.create_purchase(p_branch uuid, p_supplier uuid, p_date date, p_items jsonb, p_ref text default ''::text, p_note text default ''::text, p_update_costs boolean default true, p_key uuid default null::uuid) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid()); v_biz uuid; v_id uuid; v_it jsonb; v_qty integer; v_cost numeric;
  v_total numeric := 0;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select business_id into v_biz from public.branches where id = p_branch and is_active;
  if v_biz is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p_supplier is not null and not exists (select 1 from public.suppliers s where s.id = p_supplier and s.business_id = v_biz and s.is_active) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 200 then
    raise exception 'Artículos no válidos';
  end if;
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select id into v_id from public.purchases where created_by = v_uid and idempotency_key = p_key;
    if found then return v_id; end if;
  end if;
  for v_it in select * from jsonb_array_elements(p_items) loop
    v_qty := (v_it->>'quantity')::integer; v_cost := (v_it->>'unit_cost')::numeric;
    if v_qty is null or v_qty < 1 or v_qty > 100000 or v_cost is null or v_cost < 0 or v_cost > 1000000000 then
      raise exception 'Artículo de compra no válido';
    end if;
    v_total := v_total + round(v_qty * v_cost, 2);
  end loop;
  insert into public.purchases (business_id, branch_id, supplier_id, invoice_ref, purchase_date, total, note, idempotency_key, created_by)
    values (v_biz, p_branch, p_supplier, coalesce(p_ref, ''), coalesce(p_date, (now() at time zone 'America/Mexico_City')::date), v_total, coalesce(p_note, ''), p_key, v_uid)
    returning id into v_id;
  for v_it in select * from jsonb_array_elements(p_items) loop
    v_qty := (v_it->>'quantity')::integer; v_cost := round((v_it->>'unit_cost')::numeric, 2);
    insert into public.purchase_items (purchase_id, business_id, branch_id, variant_id, quantity, unit_cost, line_total)
      values (v_id, v_biz, p_branch, (v_it->>'variant_id')::uuid, v_qty, v_cost, round(v_qty * v_cost, 2));
    perform private.apply_stock_movement(p_branch, (v_it->>'variant_id')::uuid, v_qty, 'purchase_in',
      left('Compra ' || coalesce(p_ref, ''), 300), null, v_uid, null);
    if p_update_costs then
      insert into public.variant_costs (variant_id, business_id, cost_price, updated_by)
        values ((v_it->>'variant_id')::uuid, v_biz, v_cost, v_uid)
        on conflict (variant_id) do update set cost_price = excluded.cost_price, updated_at = now(), updated_by = excluded.updated_by;
    end if;
  end loop;
  perform private.audit('purchase', 'purchases', v_id, v_biz, p_branch,
    jsonb_build_object('total', v_total, 'supplier_id', p_supplier, 'ref', coalesce(p_ref, ''), 'update_costs', p_update_costs));
  return v_id;
end;
$$;

-- register_expense: fecha de gasto por defecto
create or replace function public.register_expense(p_branch uuid, p_concept text, p_amount numeric, p_date date default null::date, p_session uuid default null::uuid, p_key uuid default null::uuid) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid()); v_biz uuid; v_id uuid; v_mv uuid; ss public.cash_sessions%rowtype; v_amt numeric;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select business_id into v_biz from public.branches where id = p_branch and is_active;
  if v_biz is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  v_amt := round(coalesce(p_amount, 0), 2);
  if v_amt <= 0 or v_amt > 1000000000 then raise exception 'Importe no válido'; end if;
  if p_concept is null or length(trim(p_concept)) not between 1 and 200 then raise exception 'Concepto no válido'; end if;
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select id into v_id from public.expenses where created_by = v_uid and idempotency_key = p_key;
    if found then return v_id; end if;
  end if;
  if p_session is not null then
    select * into ss from public.cash_sessions where id = p_session for update;
    if not found or ss.branch_id <> p_branch or ss.status <> 'open' then raise exception 'Caja no disponible'; end if;
    insert into public.cash_movements (business_id, branch_id, session_id, movement_type, amount, note, created_by)
      values (v_biz, p_branch, p_session, 'expense', v_amt, trim(p_concept), v_uid) returning id into v_mv;
  end if;
  insert into public.expenses (business_id, branch_id, concept, amount, expense_date, session_id, cash_movement_id, idempotency_key, created_by)
    values (v_biz, p_branch, trim(p_concept), v_amt, coalesce(p_date, (now() at time zone 'America/Mexico_City')::date), p_session, v_mv, p_key, v_uid)
    returning id into v_id;
  perform private.audit('expense', 'expenses', v_id, v_biz, p_branch,
    jsonb_build_object('concept', trim(p_concept), 'amount', v_amt, 'session_id', p_session));
  return v_id;
end;
$$;

-- record_cash_movement: el gasto de caja también usa la fecha local
-- (solo cambia la zona horaria de la fecha; el resto de la función es la
--  misma que deja la migración 0009, incluida la auditoría).
create or replace function public.record_cash_movement(p_session uuid, p_type text, p_amount numeric, p_note text default ''::text, p_key uuid default null::uuid) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare v_uid uuid := (select auth.uid()); s public.cash_sessions%rowtype; v_id uuid;
begin
  if v_uid is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p_type not in ('income','expense','withdrawal') then raise exception 'Tipo de movimiento no válido'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 1000000000 then raise exception 'Importe no válido'; end if;
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select id into v_id from public.cash_movements where created_by = v_uid and idempotency_key = p_key;
    if found then return v_id; end if;
  end if;
  select * into s from public.cash_sessions where id = p_session for update;
  if not found or s.status <> 'open' or not private.has_branch_access(s.branch_id)
     or (s.cashier_id <> v_uid and not private.is_owner()) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  insert into public.cash_movements (business_id, branch_id, session_id, movement_type, amount, note, idempotency_key, created_by)
    values (s.business_id, s.branch_id, s.id, p_type, round(p_amount, 2), coalesce(p_note, ''), p_key, v_uid)
    returning id into v_id;
  if p_type = 'expense' then
    insert into public.expenses (business_id, branch_id, concept, amount, expense_date, session_id, cash_movement_id, created_by)
      values (s.business_id, s.branch_id, left(coalesce(nullif(trim(p_note), ''), 'Gasto de caja'), 200),
              round(p_amount, 2), (now() at time zone 'America/Mexico_City')::date, s.id, v_id, v_uid);
  end if;
  perform private.audit('cash_movement', 'cash_movements', v_id, s.business_id, s.branch_id,
    jsonb_build_object('type', p_type, 'amount', round(p_amount, 2), 'note', coalesce(p_note, ''),
                       'session_id', p_session));
  return v_id;
end;
$$;
