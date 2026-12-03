-- MODAS SOPHIE POS | Migración 0009: auditoría del dinero + RLS de líneas de venta (AUD-02, AUD-03, AUD-32, AUD-70)
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta nueva,
-- pega todo este archivo y pulsa Run. No borra ningún dato existente.
--
-- Qué corrige:
-- 1. AUD-03: las operaciones de dinero ahora dejan rastro en audit_log:
--    create_sale, open_cash_session, close_cash_session, record_cash_movement,
--    register_credit_payment, transfer_stock, adjust_stock, unlock_my_pin y
--    enroll_device llaman a private.audit. Antes una venta, un retiro o un
--    cierre de caja con diferencia no dejaban ningún registro auditable.
-- 2. AUD-02: las políticas de lectura de sale_items, sale_payments y
--    sale_exchange_payments ahora exigen acceso a la sucursal de la venta
--    (antes bastaba con que la venta existiera, así que cualquier cajero
--    podía leer las líneas de todos los negocios y sucursales).
-- 3. AUD-32: pin_login_check ya no es ejecutable por usuarios anónimos
--    (revoke a public/anon; grant explícito a authenticated y service_role,
--    que es quien la llama desde la Edge Function).
-- 4. AUD-70: unlock_my_pin y enroll_device quedan auditados.

-- ===== 1. create_sale: auditar la venta =====
create or replace function public.create_sale(p_branch uuid, p_session uuid, p_items jsonb, p_payments jsonb, p_customer uuid default null::uuid, p_discount numeric default 0, p_note text default ''::text, p_key uuid default null::uuid) returns uuid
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
                            subtotal, discount, total, paid_amount, credit_amount, note, idempotency_key)
    values (v_biz, p_branch, p_session, v_uid, p_customer, v_ticket,
            case when v_quick = v_cnt then 'quick' else 'normal' end,
            v_gross, v_discount, v_total, v_paid, v_credit, coalesce(p_note, ''), p_key)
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
                       'customer_id', p_customer, 'session_id', p_session));
  return v_sale;
end;
$$;

-- ===== 2. open_cash_session: auditar la apertura =====
create or replace function public.open_cash_session(p_branch uuid, p_opening numeric, p_key uuid default null::uuid) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare v_uid uuid := (select auth.uid()); v_biz uuid; v_id uuid;
begin
  if v_uid is null or not private.has_branch_access(p_branch) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if p_opening is null or p_opening < 0 or p_opening > 1000000000 then
    raise exception 'Fondo inicial no válido';
  end if;
  select business_id into v_biz from public.branches where id = p_branch and is_active;
  if v_biz is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select id into v_id from public.cash_sessions where cashier_id = v_uid and idempotency_key = p_key;
    if found then return v_id; end if;
  end if;
  begin
    insert into public.cash_sessions (business_id, branch_id, cashier_id, opening_amount, idempotency_key)
      values (v_biz, p_branch, v_uid, round(p_opening, 2), p_key) returning id into v_id;
  exception when unique_violation then
    raise exception 'Ya tienes una caja abierta en esta sucursal';
  end;
  perform private.audit('open_cash_session', 'cash_sessions', v_id, v_biz, p_branch,
    jsonb_build_object('opening', round(p_opening, 2)));
  return v_id;
end;
$$;

-- ===== 3. close_cash_session: auditar el cierre =====
create or replace function public.close_cash_session(p_session uuid, p_counted numeric) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare v_uid uuid := (select auth.uid()); s public.cash_sessions%rowtype; t jsonb; v_expected numeric;
begin
  if p_counted is null or p_counted < 0 or p_counted > 1000000000 then raise exception 'Importe contado no válido'; end if;
  select * into s from public.cash_sessions where id = p_session for update;
  if not found or v_uid is null or s.status <> 'open' or not private.has_branch_access(s.branch_id)
     or (s.cashier_id <> v_uid and not private.is_owner()) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  t := private.cash_totals(p_session);
  v_expected := (t->>'expected')::numeric;
  update public.cash_sessions
    set status = 'closed', closed_at = now(), closed_by = v_uid,
        expected_amount = v_expected, counted_amount = round(p_counted, 2),
        difference = round(p_counted, 2) - v_expected
    where id = p_session;
  perform private.audit('close_cash_session', 'cash_sessions', p_session, s.business_id, s.branch_id,
    jsonb_build_object('expected', v_expected, 'counted', round(p_counted, 2),
                       'difference', round(p_counted, 2) - v_expected));
  return t || jsonb_build_object('status', 'closed', 'counted', round(p_counted, 2),
                                 'difference', round(p_counted, 2) - v_expected);
end;
$$;

-- ===== 4. record_cash_movement: auditar el movimiento =====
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
              round(p_amount, 2), (now() at time zone 'UTC')::date, s.id, v_id, v_uid);
  end if;
  perform private.audit('cash_movement', 'cash_movements', v_id, s.business_id, s.branch_id,
    jsonb_build_object('type', p_type, 'amount', round(p_amount, 2), 'note', coalesce(p_note, ''),
                       'session_id', p_session));
  return v_id;
end;
$$;

-- ===== 5. register_credit_payment: auditar el abono =====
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

-- ===== 6. transfer_stock: auditar el traspaso =====
create or replace function public.transfer_stock(p_from uuid, p_to uuid, p_variant uuid, p_qty integer, p_note text default ''::text, p_key uuid default null::uuid) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare v_uid uuid := (select auth.uid()); v_bf uuid; v_bt uuid; v_id uuid;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'La cantidad debe ser mayor a cero'; end if;
  if p_from = p_to then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select t.id into v_id from public.inventory_transfers t
      where t.created_by = v_uid and t.idempotency_key = p_key;
    if found then return v_id; end if;
  end if;
  select business_id into v_bf from public.branches where id = p_from and is_active;
  select business_id into v_bt from public.branches where id = p_to and is_active;
  if v_bf is null or v_bt is null or v_bf <> v_bt then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  insert into public.inventory_transfers (business_id, from_branch_id, to_branch_id, variant_id, quantity, note, idempotency_key, created_by)
    values (v_bf, p_from, p_to, p_variant, p_qty, coalesce(p_note, ''), p_key, v_uid)
    returning id into v_id;
  -- Orden fijo por id de sucursal para evitar bloqueos cruzados
  if p_from < p_to then
    perform private.apply_stock_movement(p_from, p_variant, -p_qty, 'transfer_out', p_note, null, v_uid, v_id);
    perform private.apply_stock_movement(p_to,   p_variant,  p_qty, 'transfer_in',  p_note, null, v_uid, v_id);
  else
    perform private.apply_stock_movement(p_to,   p_variant,  p_qty, 'transfer_in',  p_note, null, v_uid, v_id);
    perform private.apply_stock_movement(p_from, p_variant, -p_qty, 'transfer_out', p_note, null, v_uid, v_id);
  end if;
  perform private.audit('transfer_stock', 'inventory_transfers', v_id, v_bf, p_from,
    jsonb_build_object('to_branch', p_to, 'variant', p_variant, 'quantity', p_qty, 'note', coalesce(p_note, '')));
  return v_id;
end;
$$;

-- ===== 7. adjust_stock: auditar el ajuste =====
create or replace function public.adjust_stock(p_branch uuid, p_variant uuid, p_delta integer, p_type text, p_note text default ''::text, p_key uuid default null::uuid) returns integer
    language plpgsql security definer
    set search_path to ''
    as $$
declare v_uid uuid := (select auth.uid()); v_existing integer; v_after integer; v_biz uuid;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p_type not in ('initial', 'purchase_in', 'adjustment') then
    raise exception 'Tipo de movimiento no válido';
  end if;
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select m.quantity_after into v_existing from public.inventory_movements m
      where m.created_by = v_uid and m.idempotency_key = p_key;
    if found then return v_existing; end if;
  end if;
  v_after := private.apply_stock_movement(p_branch, p_variant, p_delta, p_type, p_note, p_key, v_uid, null);
  select business_id into v_biz from public.branches where id = p_branch;
  perform private.audit('adjust_stock', 'inventory_movements', p_variant, v_biz, p_branch,
    jsonb_build_object('delta', p_delta, 'type', p_type, 'after', v_after, 'note', coalesce(p_note, '')));
  return v_after;
end;
$$;

-- ===== 8. unlock_my_pin: auditar el desbloqueo (AUD-70) =====
create or replace function public.unlock_my_pin() returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare v_uid uuid := (select auth.uid());
begin
  if v_uid is null or not private.has_password_session() then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  update public.employee_pins set failed_attempts = 0, locked_until = null, disabled = false where user_id = v_uid;
  perform private.audit('unlock_pin', 'employee_pins', v_uid, null, null, '{}'::jsonb);
end;
$$;

-- ===== 9. enroll_device: auditar el alta de dispositivo (AUD-70) =====
create or replace function public.enroll_device(p_label text default ''::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
declare v_uid uuid := (select auth.uid()); v_secret text; v_id uuid;
begin
  if v_uid is null or not private.has_password_session()
     or not exists (select 1 from public.profiles p where p.id = v_uid and p.is_active and not p.is_owner)
     or not exists (select 1 from public.employee_pins e where e.user_id = v_uid) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if (select count(*) from public.employee_devices d where d.user_id = v_uid and d.revoked_at is null) >= 5 then
    raise exception 'Ya hay demasiados dispositivos vinculados. Pide al dueño que revoque alguno.';
  end if;
  v_secret := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.employee_devices (user_id, secret_hash, label)
    values (v_uid, encode(extensions.digest(v_secret, 'sha256'), 'hex'), left(coalesce(p_label, ''), 60))
    returning id into v_id;
  perform private.audit('enroll_device', 'employee_devices', v_id, null, null,
    jsonb_build_object('label', left(coalesce(p_label, ''), 60)));
  return jsonb_build_object('device_id', v_id, 'secret', v_secret);
end;
$$;

-- ===== 10. RLS: líneas de venta solo para quien tiene acceso a la sucursal (AUD-02) =====
drop policy if exists sale_items_select on public.sale_items;
create policy sale_items_select on public.sale_items for select to authenticated
  using (((select private.is_owner()) or (exists (select 1 from public.sales s
    where s.id = sale_items.sale_id and (select private.has_branch_access(s.branch_id))))));

drop policy if exists sale_payments_select on public.sale_payments;
create policy sale_payments_select on public.sale_payments for select to authenticated
  using (((select private.is_owner()) or (exists (select 1 from public.sales s
    where s.id = sale_payments.sale_id and (select private.has_branch_access(s.branch_id))))));

drop policy if exists sale_exchange_payments_select on public.sale_exchange_payments;
create policy sale_exchange_payments_select on public.sale_exchange_payments for select to authenticated
  using (((select private.is_owner()) or (exists (select 1 from public.sale_exchanges e
    where e.id = sale_exchange_payments.exchange_id and (select private.has_branch_access(e.branch_id))))));

-- ===== 11. pin_login_check: ya no ejecutable por anónimos (AUD-32) =====
-- La Edge Function pin-login la llama con service_role; el grant explícito a
-- service_role garantiza que siga funcionando tras el revoke.
revoke all on function public.pin_login_check(uuid, text, text) from public, anon;
grant execute on function public.pin_login_check(uuid, text, text) to authenticated, service_role;
