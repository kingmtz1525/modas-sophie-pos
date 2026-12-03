-- MODAS SOPHIE POS | Migración 0012: efectivo recibido/cambio, borrados, variante atómica (AUD-36, AUD-41, AUD-44, AUD-59, AUD-73)
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta nueva,
-- pega todo este archivo y pulsa Run. No borra ningún dato existente.
--
-- Qué corrige:
-- 1. AUD-41: la venta guarda el efectivo recibido y el cambio entregado (la
--    app ya los pedía al cobrar, pero no se guardaban en ningún lado). El
--    ticket los muestra y quedan en el registro de la venta.
-- 2. AUD-36: no se pueden registrar abonos en créditos de un cliente
--    desactivado (antes sí, y el crédito quedaba huérfano de su cliente).
-- 3. AUD-44: el dueño puede eliminar variantes, clientes y proveedores que
--    no tengan historial (ventas, compras, créditos o movimientos). Con
--    historial, solo se pueden desactivar, como ya pasa con los productos.
-- 4. AUD-59: vista v_credits_paid para el historial de créditos liquidados.
-- 5. AUD-73: update_variant actualiza variante y costo en una sola
--    transacción (antes eran dos llamadas y podía quedar la variante sin su
--    costo). Si el SKU choca con otra variante, se le agrega -2, -3… hasta
--    encontrar uno libre, en vez de fallar.

-- ===== 1. AUD-41: columnas de efectivo recibido y cambio =====
alter table public.sales add column if not exists received_amount numeric;
alter table public.sales add column if not exists change_amount numeric;

-- create_sale con p_received / p_change (cuerpo igual al de la migración 0009,
-- que ya audita la venta; solo se agregan los dos parámetros y las columnas).
create or replace function public.create_sale(p_branch uuid, p_session uuid, p_items jsonb, p_payments jsonb, p_customer uuid default null::uuid, p_discount numeric default 0, p_note text default ''::text, p_key uuid default null::uuid, p_received numeric default null::numeric, p_change numeric default null::numeric) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid());
  v_biz uuid; s public.cash_sessions%rowtype; v_sale uuid; v_existing uuid;
  v_item jsonb; v_pay jsonb; v_lines jsonb := '[]'::jsonb; v_line jsonb;
  v_variant uuid; v_qty integer; v_price numeric; v_idisc numeric; v_desc text; v_cost numeric; v_known boolean;
  v_gross numeric := 0; v_item_disc numeric := 0; v_lt numeric; v_discount numeric; v_total numeric;
  v_paid numeric := 0; v_credit numeric; v_quick integer := 0; v_cnt integer;
  v_ticket integer; v_item_id uuid; v_can_discount boolean; v_method uuid; v_amt numeric;
  v_global numeric := coalesce(p_discount, 0);
begin
  if v_uid is null or not private.has_branch_access(p_branch) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  select business_id into v_biz from public.branches where id = p_branch and is_active;
  if v_biz is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;

  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select id into v_existing from public.sales where cashier_id = v_uid and idempotency_key = p_key;
    if found then return v_existing; end if;
  end if;

  select * into s from public.cash_sessions where id = p_session for update;
  if not found or s.branch_id <> p_branch or s.cashier_id <> v_uid or s.status <> 'open' then
    raise exception 'Caja no disponible';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' then raise exception 'Artículos no válidos'; end if;
  v_cnt := jsonb_array_length(p_items);
  if v_cnt < 1 or v_cnt > 100 then raise exception 'La venta debe tener entre 1 y 100 artículos'; end if;
  if p_payments is null then p_payments := '[]'::jsonb; end if;
  if jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) > 10 then raise exception 'Pagos no válidos'; end if;
  if v_global < 0 then raise exception 'Descuento no válido'; end if;
  if p_received is not null and (p_received < 0 or p_received > 1000000000) then raise exception 'Efectivo recibido no válido'; end if;
  if p_change is not null and (p_change < 0 or p_change > 1000000000) then raise exception 'Cambio no válido'; end if;

  v_can_discount := private.is_owner() or exists (
    select 1 from public.assignments a
    where a.user_id = v_uid and a.branch_id = p_branch and a.is_active and a.can_discount);

  -- Pasada 1: validar y calcular (el precio de catálogo siempre viene de la base de datos)
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_qty := (v_item->>'quantity')::integer;
    if v_qty is null or v_qty < 1 or v_qty > 100000 then raise exception 'Cantidad no válida'; end if;
    v_idisc := coalesce((v_item->>'discount')::numeric, 0);
    if v_idisc < 0 then raise exception 'Descuento no válido'; end if;
    if v_idisc > 0 and not v_can_discount then raise exception 'Descuento no autorizado'; end if;
    v_variant := nullif(v_item->>'variant_id', '')::uuid;
    if v_variant is not null then
      select v.sale_price,
             left(p.name || case when v.size <> '' then ' ' || v.size else '' end
                         || case when v.color <> '' then ' ' || v.color else '' end, 200)
        into v_price, v_desc
        from public.product_variants v join public.products p on p.id = v.product_id
        where v.id = v_variant and v.business_id = v_biz and v.is_active and p.is_active;
      if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
      select c.cost_price, true into v_cost, v_known
        from public.variant_costs c where c.variant_id = v_variant and c.business_id = v_biz;
      if not found then v_cost := 0; v_known := false; end if;
    else
      v_price := (v_item->>'unit_price')::numeric;
      if v_price is null or v_price < 0 or v_price > 1000000000 then raise exception 'Precio no válido'; end if;
      v_desc := left(coalesce(nullif(trim(v_item->>'description'), ''), 'Venta rápida'), 200);
      v_cost := 0; v_known := false; v_quick := v_quick + 1;
    end if;
    v_lt := round(v_qty * v_price - v_idisc, 2);
    if v_lt < 0 then raise exception 'Descuento mayor al importe'; end if;
    v_gross := v_gross + round(v_qty * v_price, 2);
    v_item_disc := v_item_disc + v_idisc;
    v_lines := v_lines || jsonb_build_object('variant_id', v_variant, 'description', v_desc,
      'quantity', v_qty, 'unit_price', v_price, 'discount', v_idisc, 'line_total', v_lt,
      'unit_cost', v_cost, 'cost_known', v_known);
  end loop;

  if v_global > 0 and not v_can_discount then raise exception 'Descuento no autorizado'; end if;
  if v_global > v_gross - v_item_disc then raise exception 'Descuento mayor al importe'; end if;
  v_discount := v_item_disc + v_global;
  v_total := v_gross - v_discount;
  if v_total <= 0 then raise exception 'El total debe ser mayor a cero'; end if;

  for v_pay in select * from jsonb_array_elements(p_payments) loop
    v_amt := (v_pay->>'amount')::numeric;
    if v_amt is null or v_amt <= 0 or v_amt > 1000000000 then raise exception 'Importe de pago no válido'; end if;
    if not exists (select 1 from public.payment_methods m
                   where m.id = (v_pay->>'method_id')::uuid and m.business_id = v_biz and m.is_active) then
      raise exception 'Método de pago no válido';
    end if;
    v_paid := v_paid + round(v_amt, 2);
  end loop;
  if v_paid > v_total then raise exception 'El pago excede el total'; end if;
  v_credit := v_total - v_paid;

  if p_customer is not null or v_credit > 0 then
    if p_customer is null or not exists (select 1 from public.customers c
         where c.id = p_customer and c.branch_id = p_branch and c.is_active) then
      raise exception 'Cliente no válido para esta venta';
    end if;
  end if;

  -- Pasada 2: registrar
  insert into public.branch_counters (branch_id, last_ticket) values (p_branch, 1)
    on conflict (branch_id) do update set last_ticket = public.branch_counters.last_ticket + 1
    returning last_ticket into v_ticket;

  insert into public.sales (business_id, branch_id, session_id, cashier_id, customer_id, ticket_no, kind,
                            subtotal, discount, total, paid_amount, credit_amount, note, idempotency_key,
                            received_amount, change_amount)
    values (v_biz, p_branch, p_session, v_uid, p_customer, v_ticket,
            case when v_quick = v_cnt then 'quick' else 'normal' end,
            v_gross, v_discount, v_total, v_paid, v_credit, coalesce(p_note, ''), p_key,
            case when p_received is null then null else round(p_received, 2) end,
            case when p_change is null then null else round(p_change, 2) end)
    returning id into v_sale;

  for v_line in select * from jsonb_array_elements(v_lines) loop
    insert into public.sale_items (sale_id, business_id, branch_id, variant_id, description, quantity, unit_price, discount, line_total)
      values (v_sale, v_biz, p_branch, nullif(v_line->>'variant_id', '')::uuid, v_line->>'description',
              (v_line->>'quantity')::integer, (v_line->>'unit_price')::numeric,
              (v_line->>'discount')::numeric, (v_line->>'line_total')::numeric)
      returning id into v_item_id;
    insert into public.sale_item_costs (sale_item_id, business_id, unit_cost, cost_known)
      values (v_item_id, v_biz, (v_line->>'unit_cost')::numeric, (v_line->>'cost_known')::boolean);
    if nullif(v_line->>'variant_id', '') is not null then
      perform private.apply_stock_movement(p_branch, (v_line->>'variant_id')::uuid,
        -((v_line->>'quantity')::integer), 'sale_out', 'Venta #' || v_ticket, null, v_uid, null);
    end if;
  end loop;

  for v_pay in select * from jsonb_array_elements(p_payments) loop
    insert into public.sale_payments (sale_id, business_id, branch_id, payment_method_id, amount)
      values (v_sale, v_biz, p_branch, (v_pay->>'method_id')::uuid, round((v_pay->>'amount')::numeric, 2));
  end loop;

  if v_credit > 0 then
    insert into public.credits (sale_id, business_id, branch_id, customer_id, original_amount, balance)
      values (v_sale, v_biz, p_branch, p_customer, v_credit, v_credit);
  end if;
  perform private.audit('sale', 'sales', v_sale, v_biz, p_branch,
    jsonb_build_object('ticket', v_ticket, 'total', v_total, 'paid', v_paid, 'credit', v_credit,
                       'customer_id', p_customer, 'session_id', p_session,
                       'received', p_received, 'change', p_change));
  return v_sale;
end;
$$;

-- ===== 2. AUD-36: sin abonos en créditos de clientes desactivados =====
create or replace function public.register_credit_payment(p_credit uuid, p_amount numeric, p_method uuid, p_session uuid, p_key uuid default null::uuid) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid()); c public.credits%rowtype; s public.cash_sessions%rowtype;
  v_id uuid; v_amt numeric; v_new numeric;
begin
  if v_uid is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select id into v_id from public.credit_payments where cashier_id = v_uid and idempotency_key = p_key;
    if found then return v_id; end if;
  end if;
  select * into c from public.credits where id = p_credit for update;
  if not found or not private.has_branch_access(c.branch_id) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if not (private.is_owner() or exists (
      select 1 from public.assignments a
      where a.user_id = v_uid and a.branch_id = c.branch_id and a.is_active and a.can_collect_payments)) then
    raise exception 'No tienes autorización para registrar abonos' using errcode = '42501';
  end if;
  -- AUD-36: el cliente del crédito debe seguir activo; si se desactivó, sus
  -- créditos quedan congelados (no se les puede abonar ni generar más).
  if not exists (select 1 from public.customers cu where cu.id = c.customer_id and cu.is_active) then
    raise exception 'El cliente está desactivado: no se pueden registrar abonos en sus créditos';
  end if;
  select * into s from public.cash_sessions where id = p_session for update;
  if not found or s.branch_id <> c.branch_id or s.cashier_id <> v_uid or s.status <> 'open' then
    raise exception 'Caja no disponible';
  end if;
  if not exists (select 1 from public.payment_methods m
                 where m.id = p_method and m.business_id = c.business_id and m.is_active) then
    raise exception 'Método de pago no válido';
  end if;
  v_amt := round(coalesce(p_amount, 0), 2);
  if v_amt <= 0 then raise exception 'Importe no válido'; end if;
  if v_amt > c.balance then raise exception 'El abono excede el saldo'; end if;
  v_new := c.balance - v_amt;
  update public.credits set balance = v_new, status = case when v_new = 0 then 'paid' else 'open' end where id = c.id;
  insert into public.credit_payments (credit_id, sale_id, business_id, branch_id, session_id, cashier_id,
                                      payment_method_id, amount, balance_before, balance_after, idempotency_key)
    values (c.id, c.sale_id, c.business_id, c.branch_id, p_session, v_uid, p_method, v_amt, c.balance, v_new, p_key)
    returning id into v_id;
  perform private.audit('credit_payment', 'credit_payments', v_id, c.business_id, c.branch_id,
    jsonb_build_object('credit_id', c.id, 'sale_id', c.sale_id, 'amount', v_amt, 'balance_after', v_new));
  return v_id;
end;
$$;

-- ===== 3. AUD-44: eliminar variante, cliente y proveedor sin historial =====
create or replace function public.delete_variant(p_business uuid, p_variant uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid()); v_sku text;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select sku into v_sku from public.product_variants where id = p_variant and business_id = p_business;
  if v_sku is null then raise exception 'Variante no encontrada'; end if;
  if exists (select 1 from public.sale_items where variant_id = p_variant)
     or exists (select 1 from public.purchase_items where variant_id = p_variant)
     or exists (select 1 from public.inventory_movements where variant_id = p_variant and movement_type <> 'initial')
     or exists (select 1 from public.inventory_transfers where variant_id = p_variant)
     or exists (select 1 from public.sale_exchanges where new_variant_id = p_variant or original_variant_id = p_variant) then
    raise exception 'La variante tiene historial (ventas, compras, movimientos o cambios) y solo se puede desactivar';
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

create or replace function public.delete_customer(p_business uuid, p_customer uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid()); v_name text; v_branch uuid;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select name, branch_id into v_name, v_branch from public.customers where id = p_customer;
  if v_name is null then raise exception 'Cliente no encontrado'; end if;
  if not exists (select 1 from public.branches where id = v_branch and business_id = p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if exists (select 1 from public.sales where customer_id = p_customer)
     or exists (select 1 from public.credits where customer_id = p_customer) then
    raise exception 'El cliente tiene ventas o créditos y solo se puede desactivar';
  end if;
  delete from public.customers where id = p_customer;
  perform private.audit('delete', 'customers', p_customer, p_business, v_branch,
    jsonb_build_object('name', v_name));
end;
$$;
revoke all on function public.delete_customer(uuid, uuid) from public, anon;
grant execute on function public.delete_customer(uuid, uuid) to authenticated;

create or replace function public.delete_supplier(p_business uuid, p_supplier uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid()); v_name text;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select name into v_name from public.suppliers where id = p_supplier and business_id = p_business;
  if v_name is null then raise exception 'Proveedor no encontrado'; end if;
  if exists (select 1 from public.purchases where supplier_id = p_supplier) then
    raise exception 'El proveedor tiene compras registradas y solo se puede desactivar';
  end if;
  delete from public.suppliers where id = p_supplier;
  perform private.audit('delete', 'suppliers', p_supplier, p_business, null,
    jsonb_build_object('name', v_name));
end;
$$;
revoke all on function public.delete_supplier(uuid, uuid) from public, anon;
grant execute on function public.delete_supplier(uuid, uuid) to authenticated;

-- ===== 4. AUD-59: vista de créditos liquidados =====
create or replace view public.v_credits_paid with (security_invoker = true) as
 select cr.id as credit_id,
    cr.business_id,
    cr.branch_id,
    cr.customer_id,
    c.name as customer_name,
    c.phone,
    sa.ticket_no,
    cr.original_amount,
    cr.balance,
    cr.created_at
   from ((public.credits cr
     join public.customers c on ((c.id = cr.customer_id)))
     left join public.sales sa on ((sa.id = cr.sale_id)))
  where (cr.status = 'paid'::text);

-- ===== 5. AUD-73: actualizar variante y costo en una sola transacción =====
create or replace function public.update_variant(
  p_business uuid, p_variant uuid, p_sku text, p_size text, p_color text,
  p_price numeric, p_cost numeric, p_min integer, p_active boolean
) returns text
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid());
  v_prod uuid; v_sku text := nullif(trim(p_sku), ''); v_try text; v_n integer := 1;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if v_sku is null or length(v_sku) > 60 then raise exception 'SKU no válido'; end if;
  if p_price is null or p_price < 0 or p_price > 1000000000 then raise exception 'Precio no válido'; end if;
  if p_cost is not null and (p_cost < 0 or p_cost > 1000000000) then raise exception 'Costo no válido'; end if;
  if p_min is null or p_min < 0 then raise exception 'Mínimo no válido'; end if;
  select product_id into v_prod from public.product_variants where id = p_variant and business_id = p_business;
  if v_prod is null then raise exception 'Variante no encontrada'; end if;
  -- SKU único por negocio (sin distinguir mayúsculas): si choca con otra
  -- variante, se agrega -2, -3… hasta encontrar uno libre.
  v_try := v_sku;
  loop
    exit when not exists (select 1 from public.product_variants v where v.business_id = p_business and v.id <> p_variant and lower(v.sku) = lower(v_try));
    v_n := v_n + 1;
    v_try := v_sku || '-' || v_n;
    if v_n > 100 then raise exception 'No se pudo asignar un SKU único'; end if;
  end loop;
  v_sku := v_try;
  update public.product_variants
    set sku = v_sku, size = coalesce(nullif(trim(p_size), ''), ''), color = coalesce(nullif(trim(p_color), ''), ''),
        sale_price = p_price, min_stock = p_min, is_active = p_active
    where id = p_variant;
  if p_cost is not null then
    insert into public.variant_costs (variant_id, business_id, cost_price, updated_by, updated_at)
      values (p_variant, p_business, p_cost, v_uid, now())
      on conflict (variant_id) do update set cost_price = excluded.cost_price, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  end if;
  -- La actualización queda auditada por el trigger audit_variants (y el costo
  -- por audit_variant_costs); no se audita aquí para no duplicar el registro.
  return v_sku;
end;
$$;
revoke all on function public.update_variant(uuid, uuid, text, text, text, numeric, numeric, integer, boolean) from public, anon;
grant execute on function public.update_variant(uuid, uuid, text, text, text, numeric, numeric, integer, boolean) to authenticated;
