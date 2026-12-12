-- MODAS SOPHIE POS | Migración 0028: arreglos lista B aprobados por César (2026-12-11)
--
-- 1. Cambios: la política de 7 días impresa en el ticket se aplica en el
--    servidor, con autorización del dueño como única excepción.
--    create_exchange gana p_owner_override (9 parámetros); se borra la
--    firma anterior de 8 para no dejar sobrecargas duplicadas. El cuerpo
--    es el vigente de la migración 0026 (comisión incluida) + la regla.
-- 2. Cierre de caja: se restaura el registro en auditoría que la 0015
--    perdió al redefinir close_cash_session. La función ya permitía al
--    dueño cerrar la caja de un empleado y guarda closed_by; ahora el
--    cierre también queda en audit_log con quién era el cajero y quién cerró.
-- 3. Tickets por SMS: el bucket "tickets" deja de ser público. El link
--    del PDF ahora es firmado y caduca a los 90 días (la app lo genera
--    con createSignedUrl); los links públicos viejos dejan de abrir.
--    Solo el personal autenticado puede leer/firmar objetos del bucket.
-- No se borra ni se modifica ningún dato de negocio.

-- ===== 1. create_exchange con regla de 7 días =====
drop function if exists public.create_exchange(uuid, uuid, integer, uuid, uuid, jsonb, uuid, numeric);

create function public.create_exchange(p_branch uuid, p_session uuid, p_ticket integer, p_original_variant uuid, p_new_variant uuid, p_payments jsonb default '[]'::jsonb, p_key uuid default null::uuid, p_surcharge numeric default 0, p_owner_override boolean default false) returns jsonb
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

  -- Política impresa en el ticket ("Tienes 7 días"): 7 días calendario en
  -- America/Mexico_City desde el día de la compra. Pasado el plazo solo el
  -- dueño puede autorizar (p_owner_override); si un vendedor lo manda en
  -- true no vale y se rechaza igual.
  if ((now() at time zone 'America/Mexico_City')::date
        - (sl.created_at at time zone 'America/Mexico_City')::date) > 7
     and not (coalesce(p_owner_override, false) and private.is_owner()) then
    raise exception 'Ya pasaron los 7 días para cambiar esta venta (fue el %). Solo el dueño puede autorizar el cambio.',
      to_char(sl.created_at at time zone 'America/Mexico_City', 'DD/MM/YYYY');
  end if;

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
                       'surcharge', v_surcharge, 'fee', round(v_fee, 2),
                       'owner_override', coalesce(p_owner_override, false) and private.is_owner()));
  return jsonb_build_object('exchange_id', v_id, 'status', v_status, 'difference', v_diff,
                            'amount_due', greatest(v_diff, 0), 'message', v_msg,
                            'surcharge', v_surcharge, 'charged', greatest(v_diff, 0) + v_surcharge);
end;
$_$;

revoke all on function public.create_exchange(uuid, uuid, integer, uuid, uuid, jsonb, uuid, numeric, boolean) from public, anon;
grant execute on function public.create_exchange(uuid, uuid, integer, uuid, uuid, jsonb, uuid, numeric, boolean) to authenticated;

-- ===== 2. close_cash_session: auditar el cierre (restaura lo de la 0009) =====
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
    jsonb_build_object('cashier_id', s.cashier_id, 'closed_by', v_uid,
                       'closed_by_owner', s.cashier_id <> v_uid,
                       'expected', v_expected, 'counted', round(p_counted, 2),
                       'difference', round(p_counted, 2) - v_expected));
  if not private.is_owner() then
    t := t - 'expected';
    return t || jsonb_build_object('status', 'closed', 'counted', round(p_counted, 2), 'difference', null);
  end if;
  return t || jsonb_build_object('status', 'closed', 'counted', round(p_counted, 2),
                                 'difference', round(p_counted, 2) - v_expected);
end;
$$;

-- ===== 3. Bucket de tickets privado (links firmados de 90 días) =====
update storage.buckets set public = false where id = 'tickets';

drop policy if exists "tickets_public_read" on storage.objects;
drop policy if exists "tickets_auth_read" on storage.objects;
create policy "tickets_auth_read" on storage.objects
  for select to authenticated
  using (bucket_id = 'tickets');
-- tickets_auth_upload y tickets_auth_update (0016) se conservan.

-- Fecha de la venta para el aviso en Cambios: la RLS de sales solo deja
-- al vendedor ver sus propias ventas, así que sin esto el aviso de 7 días
-- no saldría cuando la venta la hizo otra persona. Solo devuelve la fecha.
create or replace function public.exchange_sale_date(p_branch uuid, p_ticket integer) returns timestamptz
    language plpgsql stable security definer
    set search_path to ''
    as $$
declare v_created timestamptz;
begin
  if (select auth.uid()) is null or not private.has_branch_access(p_branch) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  select created_at into v_created from public.sales
    where branch_id = p_branch and ticket_no = p_ticket;
  return v_created;
end;
$$;

revoke all on function public.exchange_sale_date(uuid, integer) from public, anon;
grant execute on function public.exchange_sale_date(uuid, integer) to authenticated;

-- Verificación (correr después):
-- select pg_get_function_identity_arguments(p.oid) from pg_proc p
--   join pg_namespace n on n.oid = p.pronamespace
--   where n.nspname = 'public' and p.proname = 'create_exchange';
--   Esperado: UNA fila, 9 parámetros, el último p_owner_override boolean.
-- select id, public from storage.buckets where id = 'tickets';
--   Esperado: public = false.
