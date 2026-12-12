-- MODAS SOPHIE POS | Migración 0026: comisión de tarjeta en abonos y cambios
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL y pega cada
-- PARTE en una consulta nueva, en orden (1 a 4), pulsando Run en cada una.
-- Es idempotente en columnas (add column if not exists + backfill acotado)
-- y no borra datos. El cliente viejo sigue funcionando tras aplicarla:
-- los parámetros nuevos tienen default 0.
--
-- Qué hace (mismo patrón que la venta, migración 0022: interruptor apagado
-- por defecto; el recargo solo se cobra si el cliente acepta):
-- 1. Abonos de crédito: `credit_payments.amount` sigue siendo la base que
--    baja el saldo (el CHECK balance_after = balance_before - amount no se
--    toca). Se agregan `surcharge_amount` (recargo que pagó el cliente),
--    `charged_amount` (base + recargo, lo que entró por Clip/Stori y lo
--    que cuadra caja/by_method) y `fee_amount` (comisión del proveedor
--    sobre lo cobrado). Filas viejas: charged_amount = amount.
-- 2. Cambios: `sale_exchanges.amount_due` sigue siendo la diferencia base
--    de mercancía; se agregan surcharge_amount, fee_amount y
--    charged_amount (= amount_due + recargo). En
--    `sale_exchange_payments`, `amount` sigue siendo lo cobrado (caja y
--    by_method ya lo suman bien) y se agregan base_amount,
--    surcharge_amount y fee_amount por pago. Filas viejas: base = amount.
-- 3. `register_credit_payment` y `create_exchange` ganan `p_surcharge`
--    (default 0). El servidor valida que el recargo sea 0 o exactamente el
--    gross-up de src/lib/fees.ts para el método y la base (recargo s tal
--    que la comisión sobre base + s sea s), y calcula fee_amount sobre lo
--    cobrado. Método sin comisión configurada: recargo debe ser 0.
-- 4. `cash_totals` y el by_method de `owner_report` cuentan el dinero de
--    abonos como charged_amount. La cobranza aplicada a deuda sigue
--    siendo amount (credit_collections no cambia) y el tope de reembolso
--    de process_return sigue sobre la base.
--
-- Decisión de Cesar: en cancelaciones/reembolsos NO se devuelve el recargo
-- automáticamente (la comisión de Clip/Stori no se recupera); el reembolso
-- sigue calculándose sobre la base, como hoy.
--
-- Nota: se hace DROP de las firmas viejas antes de crear las nuevas con
-- p_surcharge, porque create or replace no puede agregar un parámetro y
-- dejaría dos sobrecargas ambiguas. Los cuerpos parten de lo vigente
-- (register_credit_payment del dump en vivo; create_exchange y cash_totals
-- de la migración 0025), cambiando solo lo de la comisión.

-- ===== PARTE 1 de 4: columnas y backfill =====
alter table public.credit_payments
  add column if not exists charged_amount numeric(12,2),
  add column if not exists surcharge_amount numeric(12,2) not null default 0,
  add column if not exists fee_amount numeric(12,2) not null default 0;
update public.credit_payments set charged_amount = amount where charged_amount is null;

alter table public.sale_exchanges
  add column if not exists charged_amount numeric(12,2),
  add column if not exists surcharge_amount numeric(12,2) not null default 0,
  add column if not exists fee_amount numeric(12,2) not null default 0;
update public.sale_exchanges set charged_amount = amount_due where charged_amount is null;

alter table public.sale_exchange_payments
  add column if not exists base_amount numeric(12,2),
  add column if not exists surcharge_amount numeric(12,2) not null default 0,
  add column if not exists fee_amount numeric(12,2) not null default 0;
update public.sale_exchange_payments set base_amount = amount where base_amount is null;

-- Coherencia base + recargo = cobrado (solo cuando el cobrado está guardado).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'credit_payments_charged_check') then
    alter table public.credit_payments add constraint credit_payments_charged_check
      check (charged_amount is null or charged_amount = amount + surcharge_amount);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sale_exchanges_charged_check') then
    alter table public.sale_exchanges add constraint sale_exchanges_charged_check
      check (charged_amount is null or charged_amount = amount_due + surcharge_amount);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sale_exchange_payments_charged_check') then
    alter table public.sale_exchange_payments add constraint sale_exchange_payments_charged_check
      check (base_amount is null or amount = base_amount + surcharge_amount);
  end if;
end;
$$;

-- ===== PARTE 2 de 4: helpers de comisión y register_credit_payment =====
-- Comisión del proveedor sobre un monto ya cobrado (igual que
-- methodFee() en src/lib/fees.ts y que el cálculo de create_sale en 0022).
create or replace function private.method_fee(p_amount numeric, p_fee_percent numeric, p_fee_fixed numeric, p_fee_iva boolean) returns numeric
    language sql immutable
    set search_path to ''
    as $$
  select case when p_fee_percent is null then 0::numeric
    else round((p_amount * p_fee_percent / 100 + coalesce(p_fee_fixed, 0))
               * (case when p_fee_iva is false then 1 else 1.16 end), 2) end;
$$;

-- Recargo exacto (gross-up) para que el dueño se quede con la base íntegra:
-- s tal que method_fee(base + s) = s (igual que grossUpSurcharge()).
create or replace function private.gross_up_surcharge(p_base numeric, p_fee_percent numeric, p_fee_fixed numeric, p_fee_iva boolean) returns numeric
    language sql immutable
    set search_path to ''
    as $$
  select case
    when p_fee_percent is null then 0::numeric
    when 1 - (p_fee_percent / 100) * (case when p_fee_iva is false then 1 else 1.16 end) <= 0 then 0::numeric
    else round(private.method_fee(p_base, p_fee_percent, p_fee_fixed, p_fee_iva)
               / (1 - (p_fee_percent / 100) * (case when p_fee_iva is false then 1 else 1.16 end)), 2) end;
$$;

drop function if exists public.register_credit_payment(uuid, numeric, uuid, uuid, uuid);

create function public.register_credit_payment(p_credit uuid, p_amount numeric, p_method uuid, p_session uuid, p_key uuid default null::uuid, p_surcharge numeric default 0) returns uuid
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid()); c public.credits%rowtype; s public.cash_sessions%rowtype;
  v_id uuid; v_amt numeric; v_new numeric;
  v_surcharge numeric := round(coalesce(p_surcharge, 0), 2);
  v_fee_pct numeric; v_fee_fix numeric; v_fee_iva boolean; v_fee numeric; v_expected numeric;
begin
  if v_uid is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select id into v_id from public.credit_payments where cashier_id = v_uid and idempotency_key = p_key;
    if found then return v_id; end if;
  end if;
  select * into c from public.credits where id = p_credit for update;
  if not found or not private.has_branch_access(c.branch_id) then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if not (private.is_owner() or exists (select 1 from public.assignments a where a.user_id = v_uid and a.branch_id = c.branch_id and a.is_active and a.can_collect_payments)) then raise exception 'No tienes autorización para registrar abonos' using errcode = '42501'; end if;
  -- AUD-36: el cliente del crédito debe seguir activo; si se desactivó, sus créditos quedan congelados (no se les puede abonar ni generar más).
  if not exists (select 1 from public.customers cu where cu.id = c.customer_id and cu.is_active) then raise exception 'El cliente está desactivado: no se pueden registrar abonos en sus créditos'; end if;
  select * into s from public.cash_sessions where id = p_session for update;
  if not found or s.branch_id <> c.branch_id or s.cashier_id <> v_uid or s.status <> 'open' then raise exception 'Caja no disponible'; end if;
  select m.fee_percent, m.fee_fixed, m.fee_iva into v_fee_pct, v_fee_fix, v_fee_iva
    from public.payment_methods m where m.id = p_method and m.business_id = c.business_id and m.is_active;
  if not found then raise exception 'Método de pago no válido'; end if;
  v_amt := round(coalesce(p_amount, 0), 2);
  if v_amt <= 0 then raise exception 'Importe no válido'; end if;
  if v_amt > c.balance then raise exception 'El abono excede el saldo'; end if;
  -- Recargo por tarjeta: 0 (lo absorbe el dueño) o el gross-up exacto que
  -- el cliente aceptó pagar. Nunca baja saldo extra: el saldo baja v_amt.
  if v_surcharge < 0 then raise exception 'Recargo no válido'; end if;
  v_expected := private.gross_up_surcharge(v_amt, v_fee_pct, v_fee_fix, v_fee_iva);
  if v_surcharge <> 0 and v_surcharge <> v_expected then
    raise exception 'El recargo por tarjeta no es válido para este método e importe';
  end if;
  v_fee := private.method_fee(v_amt + v_surcharge, v_fee_pct, v_fee_fix, v_fee_iva);
  v_new := c.balance - v_amt;
  update public.credits set balance = v_new, status = case when v_new = 0 then 'paid' else 'open' end where id = c.id;
  insert into public.credit_payments (credit_id, sale_id, business_id, branch_id, session_id, cashier_id, payment_method_id, amount, balance_before, balance_after, idempotency_key, charged_amount, surcharge_amount, fee_amount)
    values (c.id, c.sale_id, c.business_id, c.branch_id, p_session, v_uid, p_method, v_amt, c.balance, v_new, p_key, v_amt + v_surcharge, v_surcharge, v_fee)
    returning id into v_id;
  perform private.audit('credit_payment', 'credit_payments', v_id, c.business_id, c.branch_id,
    jsonb_build_object('credit_id', c.id, 'sale_id', c.sale_id, 'amount', v_amt, 'balance_after', v_new,
                       'surcharge', v_surcharge, 'fee', v_fee, 'charged', v_amt + v_surcharge));
  return v_id;
end;
$$;

revoke all on function public.register_credit_payment(uuid, numeric, uuid, uuid, uuid, numeric) from public, anon;
grant execute on function public.register_credit_payment(uuid, numeric, uuid, uuid, uuid, numeric) to authenticated;

-- ===== PARTE 3 de 4: create_exchange con recargo =====
drop function if exists public.create_exchange(uuid, uuid, integer, uuid, uuid, jsonb, uuid);

create function public.create_exchange(p_branch uuid, p_session uuid, p_ticket integer, p_original_variant uuid, p_new_variant uuid, p_payments jsonb default '[]'::jsonb, p_key uuid default null::uuid, p_surcharge numeric default 0) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $_$
declare
  v_uid uuid := (select auth.uid()); v_biz uuid; v_allow boolean;
  ss public.cash_sessions%rowtype; sl public.sales%rowtype; si public.sale_items%rowtype; ex public.sale_exchanges%rowtype;
  v_f numeric; v_sumlt numeric; v_left integer := 0; v_orig numeric; v_new numeric; v_diff numeric;
  v_ocost numeric := 0; v_ncost numeric := 0; v_okn boolean := true; v_nkn boolean := true;
  v_pay jsonb; v_amt numeric; v_paid numeric := 0; v_msg text; v_status text; v_id uuid; v_found boolean := false;
  v_surcharge numeric := round(coalesce(p_surcharge, 0), 2);
  v_fee numeric := 0; v_fee_pct numeric; v_fee_fix numeric; v_fee_iva boolean;
  v_fee_pays integer := 0; v_pay_fee_pct numeric; v_pay_fee_fix numeric; v_pay_fee_iva boolean;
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
                                'amount_due', ex.amount_due, 'message', ex.message,
                                'surcharge', ex.surcharge_amount, 'charged', ex.charged_amount);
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

  if v_surcharge < 0 then raise exception 'Recargo no válido'; end if;
  if v_diff > 0 then
    v_status := 'more';
    for v_pay in select * from jsonb_array_elements(p_payments) loop
      v_amt := (v_pay->>'amount')::numeric;
      if v_amt is null or v_amt <= 0 or v_amt > 100000000 then raise exception 'Importe de pago no válido'; end if;
      select m.fee_percent, m.fee_fixed, m.fee_iva into v_fee_pct, v_fee_fix, v_fee_iva
        from public.payment_methods m
        where m.id = (v_pay->>'method_id')::uuid and m.business_id = v_biz and m.is_active;
      if not found then raise exception 'Método de pago no válido'; end if;
      -- Comisión del proveedor sobre lo cobrado en ese renglón (con recargo
      -- incluido si lo hubo), igual que en la venta (0022).
      v_fee := v_fee + private.method_fee(round(v_amt, 2), v_fee_pct, v_fee_fix, v_fee_iva);
      if v_fee_pct is not null then
        v_fee_pays := v_fee_pays + 1;
        v_pay_fee_pct := v_fee_pct; v_pay_fee_fix := v_fee_fix; v_pay_fee_iva := v_fee_iva;
      end if;
      v_paid := v_paid + round(v_amt, 2);
    end loop;
    -- Recargo por tarjeta: 0 (lo absorbe el dueño) o el gross-up exacto
    -- sobre la diferencia, y solo con un único pago con tarjeta (la UI
    -- cobra la diferencia con un solo método). Nunca cambia la diferencia
    -- de mercancía: amount_due sigue siendo v_diff.
    if v_surcharge > 0 then
      if jsonb_array_length(p_payments) <> 1 or v_fee_pays <> 1 then
        raise exception 'El recargo por tarjeta solo aplica cuando la diferencia se paga con un solo método con tarjeta';
      end if;
      if v_surcharge <> private.gross_up_surcharge(v_diff, v_pay_fee_pct, v_pay_fee_fix, v_pay_fee_iva) then
        raise exception 'El recargo por tarjeta no es válido para este método e importe';
      end if;
    end if;
    if v_paid < v_diff + v_surcharge then
      raise exception 'La nueva prenda tiene un costo mayor. El cliente debe pagar $% de diferencia.', to_char(v_diff, 'FM999999990.00')
        using detail = 'amount_due=' || to_char(v_diff, 'FM999999990.00');
    end if;
    if v_paid > v_diff + v_surcharge then raise exception 'El pago excede la diferencia de $%', to_char(v_diff, 'FM999999990.00'); end if;
    v_msg := 'Cambio realizado correctamente. Se cobró la diferencia de $' || to_char(v_diff, 'FM999999990.00') || '.'
      || case when v_surcharge > 0
           then ' Incluye comisión por pago con tarjeta de $' || to_char(v_surcharge, 'FM999999990.00')
                || ' (total cobrado $' || to_char(v_diff + v_surcharge, 'FM999999990.00') || ').'
           else '' end;
  elsif v_surcharge > 0 then
    raise exception 'No hay diferencia por cobrar: no aplica recargo por tarjeta';
  elsif v_diff = 0 then
    v_status := 'same';
    v_msg := 'Cambio realizado correctamente. No hay diferencia por pagar.';
  else
    v_status := 'less';
    v_msg := 'Cambio realizado correctamente. No se devuelve dinero por la diferencia de precio.';
  end if;

  insert into public.sale_exchanges (business_id, branch_id, sale_id, sale_item_id, original_variant_id, new_variant_id,
      session_id, cashier_id, original_value, new_price, difference, amount_due, status, message, idempotency_key,
      surcharge_amount, fee_amount, charged_amount)
    values (v_biz, p_branch, sl.id, si.id, p_original_variant, p_new_variant, p_session, v_uid,
            v_orig, v_new, v_diff, greatest(v_diff, 0), v_status, v_msg, p_key,
            v_surcharge, round(v_fee, 2), greatest(v_diff, 0) + v_surcharge)
    returning id into v_id;
  insert into public.exchange_costs (exchange_id, business_id, original_unit_cost, new_unit_cost, cost_known)
    values (v_id, v_biz, v_ocost, v_ncost, v_okn and v_nkn);

  if v_status = 'more' then
    for v_pay in select * from jsonb_array_elements(p_payments) loop
      select m.fee_percent, m.fee_fixed, m.fee_iva into v_fee_pct, v_fee_fix, v_fee_iva
        from public.payment_methods m where m.id = (v_pay->>'method_id')::uuid;
      -- amount = lo cobrado; base_amount = lo que cubre diferencia. Con un
      -- solo pago y recargo, la base de ese renglón es la diferencia; sin
      -- recargo, base = cobrado.
      insert into public.sale_exchange_payments (exchange_id, business_id, branch_id, payment_method_id, amount,
          base_amount, surcharge_amount, fee_amount)
        values (v_id, v_biz, p_branch, (v_pay->>'method_id')::uuid, round((v_pay->>'amount')::numeric, 2),
          round((v_pay->>'amount')::numeric, 2) - case when jsonb_array_length(p_payments) = 1 then v_surcharge else 0 end,
          case when jsonb_array_length(p_payments) = 1 then v_surcharge else 0 end,
          private.method_fee(round((v_pay->>'amount')::numeric, 2), v_fee_pct, v_fee_fix, v_fee_iva));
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
                       'new_variant', p_new_variant, 'difference', v_diff, 'status', v_status,
                       'surcharge', v_surcharge, 'fee', round(v_fee, 2)));
  return jsonb_build_object('exchange_id', v_id, 'status', v_status, 'difference', v_diff,
                            'amount_due', greatest(v_diff, 0), 'message', v_msg,
                            'surcharge', v_surcharge, 'charged', greatest(v_diff, 0) + v_surcharge);
end;
$_$;

revoke all on function public.create_exchange(uuid, uuid, integer, uuid, uuid, jsonb, uuid, numeric) from public, anon;
grant execute on function public.create_exchange(uuid, uuid, integer, uuid, uuid, jsonb, uuid, numeric) to authenticated;


-- ===== PARTE 4 de 4: cash_totals y owner_report cuentan lo cobrado =====
-- cash_totals: cuerpo de la migración 0025; solo cambia el dinero de
-- abonos (cash_collections y by_method) a charged_amount. Los pagos de
-- cambio ya sumaban sale_exchange_payments.amount = lo cobrado, sin cambio.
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
  select coalesce(sum(coalesce(cp.charged_amount, cp.amount)), 0) into v_cash_col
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
        union all select cp.payment_method_id, coalesce(cp.charged_amount, cp.amount) from public.credit_payments cp where cp.session_id = p_session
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



-- owner_report: cuerpo vigente del dump en vivo; solo cambia el by_method
-- de abonos a charged_amount (dinero que entró). credit_collections sigue
-- siendo la cobranza aplicada a deuda (amount) y exchange_collected la
-- diferencia base de mercancía (amount_due).
create or replace function public.owner_report(p_from timestamp with time zone, p_to timestamp with time zone, p_business uuid DEFAULT NULL::uuid, p_branch uuid DEFAULT NULL::uuid, p_tz text DEFAULT 'UTC'::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  b record; v_rows jsonb := '[]'::jsonb; v_fd date; v_td date;
  v_gross numeric; v_disc numeric; v_total numeric; v_paid numeric; v_credit numeric; v_cnt integer;
  v_ret numeric; v_refunds numeric; v_cogs numeric; v_ret_cogs numeric; v_ex_due numeric; v_ex_delta numeric;
  v_abonos numeric; v_exp numeric; v_pending numeric; v_diff numeric; v_unknown integer;
  v_net numeric; v_cogs_net numeric; v_gp numeric; v_op numeric; v_methods jsonb; v_branches jsonb; v_cashiers jsonb;
  t_sales numeric := 0; t_net numeric := 0; t_cogs numeric := 0; t_gp numeric := 0; t_exp numeric := 0;
  t_op numeric := 0; t_pending numeric := 0; t_diff numeric := 0;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p_from is null or p_to is null or p_to <= p_from then raise exception 'Rango de fechas no válido'; end if;
  v_fd := (p_from at time zone p_tz)::date;
  v_td := ((p_to - interval '1 microsecond') at time zone p_tz)::date;

  for b in select id, name from public.businesses where p_business is null or id = p_business order by name loop
    select coalesce(sum(s.subtotal), 0), coalesce(sum(s.discount), 0), coalesce(sum(s.total), 0),
           coalesce(sum(s.paid_amount), 0), coalesce(sum(s.credit_amount), 0), count(*)
      into v_gross, v_disc, v_total, v_paid, v_credit, v_cnt
      from public.sales s
      where s.business_id = b.id and (p_branch is null or s.branch_id = p_branch)
        and s.created_at >= p_from and s.created_at < p_to;
    select coalesce(sum(r.total_value), 0), coalesce(sum(r.refund_amount), 0) into v_ret, v_refunds
      from public.sale_returns r
      where r.business_id = b.id and (p_branch is null or r.branch_id = p_branch)
        and r.created_at >= p_from and r.created_at < p_to;
    select coalesce(sum(i.quantity * c.unit_cost), 0), count(*) filter (where not c.cost_known)
      into v_cogs, v_unknown
      from public.sale_items i join public.sale_item_costs c on c.sale_item_id = i.id
      join public.sales s on s.id = i.sale_id
      where s.business_id = b.id and (p_branch is null or s.branch_id = p_branch)
        and s.created_at >= p_from and s.created_at < p_to;
    select coalesce(sum(ri.quantity * c.unit_cost), 0) into v_ret_cogs
      from public.sale_return_items ri join public.sale_item_costs c on c.sale_item_id = ri.sale_item_id
      join public.sale_returns r on r.id = ri.return_id
      where r.business_id = b.id and (p_branch is null or r.branch_id = p_branch)
        and r.created_at >= p_from and r.created_at < p_to;
    select coalesce(sum(e.amount_due), 0), coalesce(sum(ec.new_unit_cost - ec.original_unit_cost), 0)
      into v_ex_due, v_ex_delta
      from public.sale_exchanges e join public.exchange_costs ec on ec.exchange_id = e.id
      where e.business_id = b.id and (p_branch is null or e.branch_id = p_branch)
        and e.created_at >= p_from and e.created_at < p_to;
    select coalesce(sum(cp.amount), 0) into v_abonos from public.credit_payments cp
      where cp.business_id = b.id and (p_branch is null or cp.branch_id = p_branch)
        and cp.created_at >= p_from and cp.created_at < p_to;
    select coalesce(sum(x.amount), 0) into v_exp from public.expenses x
      where x.business_id = b.id and (p_branch is null or x.branch_id = p_branch)
        and x.expense_date between v_fd and v_td;
    select coalesce(sum(cr.balance), 0) into v_pending from public.credits cr
      where cr.business_id = b.id and (p_branch is null or cr.branch_id = p_branch) and cr.status = 'open';
    select coalesce(sum(cs.difference), 0) into v_diff from public.cash_sessions cs
      where cs.business_id = b.id and (p_branch is null or cs.branch_id = p_branch)
        and cs.status = 'closed' and cs.closed_at >= p_from and cs.closed_at < p_to;

    v_net := v_total - v_ret + v_ex_due;
    v_cogs_net := v_cogs - v_ret_cogs + v_ex_delta;
    v_gp := v_net - v_cogs_net;
    v_op := v_gp - v_exp;

    select coalesce(jsonb_agg(jsonb_build_object('method', t.name, 'amount', t.amt) order by t.name), '[]'::jsonb)
      into v_methods from (
        select pm.name, sum(x.amount) as amt from (
          select sp.payment_method_id, sp.amount from public.sale_payments sp join public.sales s on s.id = sp.sale_id
            where s.business_id = b.id and (p_branch is null or s.branch_id = p_branch) and s.created_at >= p_from and s.created_at < p_to
          union all select cp.payment_method_id, coalesce(cp.charged_amount, cp.amount) from public.credit_payments cp
            where cp.business_id = b.id and (p_branch is null or cp.branch_id = p_branch) and cp.created_at >= p_from and cp.created_at < p_to
          union all select ep.payment_method_id, ep.amount from public.sale_exchange_payments ep
            where ep.business_id = b.id and (p_branch is null or ep.branch_id = p_branch) and ep.created_at >= p_from and ep.created_at < p_to
          union all select r.refund_method_id, -r.refund_amount from public.sale_returns r
            where r.refund_amount > 0 and r.business_id = b.id and (p_branch is null or r.branch_id = p_branch)
              and r.created_at >= p_from and r.created_at < p_to
        ) x join public.payment_methods pm on pm.id = x.payment_method_id group by pm.name) t;

    select coalesce(jsonb_agg(jsonb_build_object('branch_id', q.branch_id, 'branch', q.bname, 'sales_count', q.cnt, 'sales_total', q.tot) order by q.bname), '[]'::jsonb)
      into v_branches from (
        select s.branch_id, br.name as bname, count(*) as cnt, sum(s.total) as tot
        from public.sales s join public.branches br on br.id = s.branch_id
        where s.business_id = b.id and (p_branch is null or s.branch_id = p_branch) and s.created_at >= p_from and s.created_at < p_to
        group by s.branch_id, br.name) q;
    select coalesce(jsonb_agg(jsonb_build_object('cashier_id', q.cashier_id, 'cashier', q.cname, 'sales_count', q.cnt, 'sales_total', q.tot) order by q.cname), '[]'::jsonb)
      into v_cashiers from (
        select s.cashier_id, coalesce(nullif(p.full_name, ''), 'Sin nombre') as cname, count(*) as cnt, sum(s.total) as tot
        from public.sales s join public.profiles p on p.id = s.cashier_id
        where s.business_id = b.id and (p_branch is null or s.branch_id = p_branch) and s.created_at >= p_from and s.created_at < p_to
        group by s.cashier_id, p.full_name) q;

    v_rows := v_rows || jsonb_build_object(
      'business_id', b.id, 'business', b.name,
      'sales_count', v_cnt, 'sales_gross', v_gross, 'discounts', v_disc, 'sales_total', v_total,
      'returns_value', v_ret, 'refunds_paid', v_refunds, 'exchange_collected', v_ex_due,
      'net_sales', v_net, 'cogs', v_cogs_net, 'gross_profit_estimated', v_gp,
      'expenses', v_exp, 'operating_profit_estimated', v_op,
      'collected_at_sale', v_paid, 'credit_given', v_credit, 'credit_collections', v_abonos,
      'credit_pending_now', v_pending, 'cash_difference', v_diff, 'lines_without_known_cost', v_unknown,
      'by_method', v_methods, 'by_branch', v_branches, 'by_cashier', v_cashiers);
    t_sales := t_sales + v_total; t_net := t_net + v_net; t_cogs := t_cogs + v_cogs_net; t_gp := t_gp + v_gp;
    t_exp := t_exp + v_exp; t_op := t_op + v_op; t_pending := t_pending + v_pending; t_diff := t_diff + v_diff;
  end loop;

  select coalesce(jsonb_agg(e.value || jsonb_build_object(
      'share_net_sales_pct', case when t_net = 0 then 0 else round((e.value->>'net_sales')::numeric / t_net * 100, 1) end,
      'share_gross_profit_pct', case when t_gp = 0 then 0 else round((e.value->>'gross_profit_estimated')::numeric / t_gp * 100, 1) end)
    order by e.ord), '[]'::jsonb)
    into v_rows from jsonb_array_elements(v_rows) with ordinality as e(value, ord);

  return jsonb_build_object('from', p_from, 'to', p_to, 'estimated', true, 'businesses', v_rows,
    'combined', jsonb_build_object('sales_total', t_sales, 'net_sales', t_net, 'cogs', t_cogs,
      'gross_profit_estimated', t_gp, 'expenses', t_exp, 'operating_profit_estimated', t_op,
      'credit_pending_now', t_pending, 'cash_difference', t_diff));
end;
$$;
