-- MODAS SOPHIE POS | Migración 0025: arreglos de la auditoría en vivo 2026-12-11
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta
-- nueva, pega todo este archivo y pulsa Run. Es idempotente (create or
-- replace + backfill acotado) y no borra datos.
--
-- Qué corrige:
-- 1. Cambios de prenda: la función viva divergía de la migración 0010 en tres
--    puntos y todo cambio tronaba: llamaba private.left_state (la función real
--    es private.item_state), insertaba en sale_exchanges.new_value (la columna
--    real es new_price) y devolvía DETAIL 'amount_due:' (el front espera
--    'amount_due='). Se reaplica el cuerpo correcto de 0010 conservando el
--    tope vivo de importe por pago ($100,000,000, más estricto que el de 0010).
--    La comparación completa contra schema.sql no encontró otros cambios
--    legítimos posteriores que se pudieran perder.
-- 2. Cancelación de ventas: la process_return viva de 7 argumentos reembolsaba
--    y regresaba stock, pero no marcaba sales.status='cancelled', así que la
--    venta seguía sumando en Ventas, Panel, caja y reportes. Se reaplica la
--    semántica de la migración 0008: solo p_kind='cancel' marca cancelada.
--    Una devolución total con p_kind='return' NO se marca cancelada: la venta
--    existió, Ventas/Reportes la netean con sale_returns y la caja resta el
--    reembolso; marcarla cancelada además excluiría la venta completa y
--    descuadraría esos neteos. También se restaura la guarda de división por
--    cero de 0008. La process_return vieja de 5 argumentos que coexiste en el
--    dump no se toca: ninguna RPC actual la llama (cancel_sale y return_sale
--    llaman la de 7) y su lógica pone total=0, incompatible con el modelo
--    actual de devoluciones parciales.
-- 3. Backfill idempotente: ventas ya canceladas con la función rota (existe
--    sale_returns kind='cancel' y status sigue 'completed') pasan a
--    'cancelled', igual que hizo la migración 0008 en su momento.
-- 4. cash_totals: el conteo y total de ventas de la caja siguen contando solo
--    ventas 'completed'. Pero el efectivo real y el desglose por método deben
--    incluir los pagos de una venta cancelada, porque ese dinero sí entró a
--    la caja y el reembolso ya se resta por separado; si se excluyeran ambos,
--    el efectivo esperado bajaría dos veces por la misma cancelación.
-- 5. Borrar variante sin SKU: desde la migración 0024 el SKU es opcional y
--    puede ser NULL, pero delete_variant usaba el SKU como prueba de
--    existencia y respondía 'Variante no encontrada'. Ahora la existencia se
--    comprueba por id (FOUND); se conservan los bloqueos de 0021 y la
--    auditoría (el SKU auditado puede ser null).
-- 6. private.has_password_session acepta el claim amr en sus dos formatos:
--    el real de Supabase, arreglo de objetos {"method":"password",...}, y el
--    formato RFC 8176 de cadenas ["password"] que pueden emitir hooks de
--    tokens personalizados. Así coincide con el cliente y la Edge Function.

-- ===== 1. process_return (7 argumentos): marcar canceladas =====
create or replace function private.process_return(p_sale uuid, p_lines jsonb, p_kind text, p_reason text, p_method uuid, p_session uuid, p_key uuid) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid());
  sl public.sales%rowtype; cr public.credits%rowtype; ss public.cash_sessions%rowtype; si public.sale_items%rowtype;
  v_id uuid; v_f numeric; v_sumlt numeric; v_items jsonb := '[]'::jsonb; v_calc jsonb := '[]'::jsonb; v_it jsonb; r record;
  v_qty integer; v_left integer; v_done numeric; v_item_total numeric; v_rem_val numeric; v_amt numeric;
  v_total numeric := 0; v_red numeric := 0; v_refund numeric := 0; v_cap numeric; v_has_credit boolean;
begin
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select id into v_id from public.sale_returns where created_by = v_uid and idempotency_key = p_key;
    if found then return v_id; end if;
  end if;
  select * into sl from public.sales where id = p_sale for update;
  if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if sl.status = 'cancelled' then raise exception 'La venta ya está cancelada'; end if;
  if p_reason is null or length(trim(p_reason)) < 3 or length(p_reason) > 300 then
    raise exception 'Indica el motivo (mínimo 3 caracteres)';
  end if;
  select sum(line_total) into v_sumlt from public.sale_items where sale_id = p_sale;
  v_f := sl.total / nullif(v_sumlt, 0);
  if v_f is null then raise exception 'Venta sin artículos'; end if;

  if p_lines is null then
    for r in select i.id from public.sale_items i where i.sale_id = p_sale order by i.id loop
      select qty_left into v_left from private.item_state(r.id);
      if v_left > 0 then v_items := v_items || jsonb_build_object('item', r.id, 'qty', v_left); end if;
    end loop;
  else
    if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) not between 1 and 100 then
      raise exception 'Artículos no válidos';
    end if;
    for v_it in select * from jsonb_array_elements(p_lines) loop
      v_items := v_items || jsonb_build_object('item', (v_it->>'sale_item_id')::uuid, 'qty', (v_it->>'quantity')::integer);
    end loop;
  end if;
  if jsonb_array_length(v_items) = 0 then raise exception 'No hay artículos por devolver'; end if;
  if (select count(distinct e->>'item') from jsonb_array_elements(v_items) e) <> jsonb_array_length(v_items) then
    raise exception 'Artículo repetido en la devolución';
  end if;

  for v_it in select * from jsonb_array_elements(v_items) loop
    select * into si from public.sale_items i where i.id = (v_it->>'item')::uuid and i.sale_id = p_sale;
    if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
    v_qty := (v_it->>'qty')::integer;
    select qty_left, value_done into v_left, v_done from private.item_state(si.id);
    if v_qty is null or v_qty < 1 or v_qty > v_left then raise exception 'Cantidad a devolver no válida'; end if;
    v_item_total := round(si.line_total * v_f, 2);
    v_rem_val := greatest(v_item_total - v_done, 0);
    if v_qty = v_left then v_amt := v_rem_val;
    else v_amt := least(round(v_qty * si.line_total * v_f / si.quantity, 2), v_rem_val); end if;
    v_total := v_total + v_amt;
    v_calc := v_calc || jsonb_build_object('item', si.id, 'qty', v_qty, 'amount', v_amt, 'variant', si.variant_id);
  end loop;

  select * into cr from public.credits where sale_id = p_sale for update;
  v_has_credit := found;
  if v_has_credit then v_red := least(v_total, cr.balance); end if;
  v_refund := v_total - v_red;

  if v_refund > 0 then
    if p_method is null or not exists (select 1 from public.payment_methods m
         where m.id = p_method and m.business_id = sl.business_id and m.is_active) then
      raise exception 'Indica un método de reembolso válido';
    end if;
    select * into ss from public.cash_sessions where id = p_session for update;
    if not found or ss.branch_id <> sl.branch_id or ss.status <> 'open' then
      raise exception 'Se necesita una caja abierta de la sucursal para el reembolso';
    end if;
    v_cap := sl.paid_amount
           + coalesce((select sum(cp.amount) from public.credit_payments cp where cp.sale_id = p_sale), 0)
           - coalesce((select sum(rr.refund_amount) from public.sale_returns rr where rr.sale_id = p_sale), 0);
    if v_refund > v_cap then raise exception 'El reembolso excede lo cobrado'; end if;
  end if;

  insert into public.sale_returns (business_id, branch_id, sale_id, kind, reason, total_value, credit_reduction,
                                   refund_amount, refund_method_id, session_id, idempotency_key, created_by)
    values (sl.business_id, sl.branch_id, sl.id, p_kind, trim(p_reason), v_total, v_red, v_refund,
            case when v_refund > 0 then p_method end, case when v_refund > 0 then p_session end, p_key, v_uid)
    returning id into v_id;

  for v_it in select * from jsonb_array_elements(v_calc) loop
    insert into public.sale_return_items (return_id, sale_item_id, business_id, branch_id, quantity, amount)
      values (v_id, (v_it->>'item')::uuid, sl.business_id, sl.branch_id, (v_it->>'qty')::integer, (v_it->>'amount')::numeric);
    if nullif(v_it->>'variant', '') is not null then
      perform private.apply_stock_movement(sl.branch_id, (v_it->>'variant')::uuid, (v_it->>'qty')::integer,
        case when p_kind = 'cancel' then 'sale_cancel_in' else 'sale_return_in' end,
        left('Devolución venta #' || sl.ticket_no || ': ' || trim(p_reason), 300), null, v_uid, null);
    end if;
  end loop;

  if v_has_credit and v_red > 0 then
    update public.credits set balance = balance - v_red,
      status = case when balance - v_red = 0 then 'paid' else 'open' end where id = cr.id;
  end if;

  perform private.audit(p_kind, 'sale_returns', v_id, sl.business_id, sl.branch_id,
    jsonb_build_object('sale_id', sl.id, 'ticket', sl.ticket_no, 'total_value', v_total,
                       'credit_reduction', v_red, 'refund', v_refund, 'reason', trim(p_reason)));
  if p_kind = 'cancel' then
    update public.sales set status = 'cancelled' where id = sl.id;
  end if;
  return v_id;
end;
$$;


-- ===== 2. Backfill de ventas ya canceladas con la función rota =====
update public.sales s set status = 'cancelled'
 where s.status = 'completed'
   and exists (select 1 from public.sale_returns r where r.sale_id = s.id and r.kind = 'cancel');

-- ===== 3. cash_totals: efectivo real sin doble descuento al cancelar =====
create or replace function private.cash_totals(p_session uuid) returns jsonb
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare
  s public.cash_sessions%rowtype;
  v_cnt integer; v_tot numeric; v_cred numeric;
  v_cash_sales numeric; v_cash_col numeric; v_cash_exch numeric; v_cash_ref numeric;
  v_inc numeric; v_exp numeric; v_wd numeric; v_expected numeric; v_by jsonb;
begin
  select * into s from public.cash_sessions where id = p_session;
  if not found then return null; end if;
  select count(*), coalesce(sum(total), 0), coalesce(sum(credit_amount), 0)
    into v_cnt, v_tot, v_cred from public.sales where session_id = p_session and status = 'completed';
  select coalesce(sum(sp.amount), 0) into v_cash_sales
    from public.sale_payments sp join public.sales sa on sa.id = sp.sale_id
    join public.payment_methods pm on pm.id = sp.payment_method_id
    where sa.session_id = p_session and pm.kind = 'cash';
  select coalesce(sum(cp.amount), 0) into v_cash_col
    from public.credit_payments cp join public.payment_methods pm on pm.id = cp.payment_method_id
    where cp.session_id = p_session and pm.kind = 'cash';
  select coalesce(sum(p.amount), 0) into v_cash_exch
    from public.sale_exchange_payments p join public.sale_exchanges e on e.id = p.exchange_id
    join public.payment_methods pm on pm.id = p.payment_method_id
    where e.session_id = p_session and pm.kind = 'cash';
  select coalesce(sum(r.refund_amount), 0) into v_cash_ref
    from public.sale_returns r join public.payment_methods pm on pm.id = r.refund_method_id
    where r.session_id = p_session and pm.kind = 'cash';
  select coalesce(sum(amount) filter (where movement_type = 'income'), 0),
         coalesce(sum(amount) filter (where movement_type = 'expense'), 0),
         coalesce(sum(amount) filter (where movement_type = 'withdrawal'), 0)
    into v_inc, v_exp, v_wd from public.cash_movements where session_id = p_session;
  v_expected := s.opening_amount + v_cash_sales + v_cash_col + v_cash_exch + v_inc - v_exp - v_wd - v_cash_ref;
  select coalesce(jsonb_agg(jsonb_build_object('method', t.name, 'kind', t.kind, 'amount', t.amt) order by t.name), '[]'::jsonb)
    into v_by from (
      select pm.name, pm.kind, sum(x.amount) as amt from (
        select sp.payment_method_id, sp.amount from public.sale_payments sp
          join public.sales sa on sa.id = sp.sale_id where sa.session_id = p_session
        union all select cp.payment_method_id, cp.amount from public.credit_payments cp where cp.session_id = p_session
        union all select p.payment_method_id, p.amount from public.sale_exchange_payments p
          join public.sale_exchanges e on e.id = p.exchange_id where e.session_id = p_session
        union all select r.refund_method_id, -r.refund_amount from public.sale_returns r
          where r.session_id = p_session and r.refund_amount > 0
      ) x join public.payment_methods pm on pm.id = x.payment_method_id
      group by pm.name, pm.kind) t;
  return jsonb_build_object(
    'session_id', p_session, 'status', s.status, 'opening', s.opening_amount,
    'sales_count', v_cnt, 'sales_total', v_tot, 'credit_given', v_cred,
    'cash_sales', v_cash_sales, 'cash_collections', v_cash_col,
    'cash_exchanges', v_cash_exch, 'cash_refunds', v_cash_ref,
    'income', v_inc, 'expense', v_exp, 'withdrawal', v_wd,
    'expected', v_expected, 'by_method', v_by);
end;
$$;


-- ===== 4. create_exchange: cuerpo correcto de la migración 0010 =====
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
      if v_amt is null or v_amt <= 0 or v_amt > 100000000 then raise exception 'Importe de pago no válido'; end if;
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

revoke all on function public.create_exchange(uuid, uuid, integer, uuid, uuid, jsonb, uuid) from public, anon;
grant execute on function public.create_exchange(uuid, uuid, integer, uuid, uuid, jsonb, uuid) to authenticated;

-- ===== 5. delete_variant: existencia por id, no por SKU =====
create or replace function public.delete_variant(p_business uuid, p_variant uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid()); v_sku text;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select sku into v_sku from public.product_variants where id = p_variant and business_id = p_business;
  if not found then raise exception 'Variante no encontrada'; end if;
  -- Migración 0021: los movimientos de inventario ya no bloquean la eliminación
  -- de la variante; solo las ventas, las compras, los traspasos y los cambios.
  if exists (select 1 from public.sale_items where variant_id = p_variant)
     or exists (select 1 from public.purchase_items where variant_id = p_variant)
     or exists (select 1 from public.inventory_transfers where variant_id = p_variant)
     or exists (select 1 from public.sale_exchanges where new_variant_id = p_variant or original_variant_id = p_variant) then
    raise exception 'La variante tiene ventas, compras, traspasos o cambios y solo se puede desactivar';
  end if;
  delete from public.variant_costs where variant_id = p_variant;
  delete from public.stock_levels where variant_id = p_variant;
  delete from public.inventory_movements where variant_id = p_variant;
  delete from public.product_variants where id = p_variant;
  perform private.audit('delete', 'product_variants', p_variant, p_business, null,
    jsonb_build_object('sku', v_sku));
end;
$$;

revoke all on function public.delete_variant(uuid, uuid) from public, anon;
grant execute on function public.delete_variant(uuid, uuid) to authenticated;

-- ===== 6. has_password_session: amr en formato objeto o cadena =====
create or replace function private.has_password_session() returns boolean
    language sql stable
    set search_path to ''
    as $$
  select exists (
    select 1
      from jsonb_array_elements(coalesce((select auth.jwt()) -> 'amr', '[]'::jsonb)) a
     where a = '"password"'::jsonb
        or a ->> 'method' = 'password');
$$;
