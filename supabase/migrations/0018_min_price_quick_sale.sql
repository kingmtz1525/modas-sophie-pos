-- MODAS SOPHIE POS | Migración 0018: precio mínimo $5 en venta rápida (AUD-68)
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta nueva,
-- pega todo este archivo y pulsa Run. No borra ningún dato existente.
--
-- Qué corrige:
-- Una venta rápida (artículo sin variante, con precio escrito a mano) se podía
-- registrar en $0 o en centavos por un error de dedo. Ahora el servidor exige
-- que el precio unitario de esas líneas sea de al menos $5 (decisión del dueño,
-- 2026-12-03). La app también lo valida en el formulario de Venta rápida.
-- Los precios del catálogo no cambian: un producto barato del catálogo se
-- sigue vendiendo a su precio. Solo las líneas escritas a mano tienen mínimo.
--
-- Nota: el cuerpo de create_sale se copió tal cual está en vivo (el dump de
-- schema.sql), cambiando solo esa validación. La versión de la migración 0012
-- tenía límites distintos (1e9 en vez de 1e8) y otro mensaje de error, así que
-- NO se usó como base para no revertir esos valores.

create or replace function public.create_sale(p_branch uuid, p_session uuid, p_items jsonb, p_payments jsonb, p_customer uuid DEFAULT NULL::uuid, p_discount numeric DEFAULT 0, p_note text DEFAULT ''::text, p_key uuid DEFAULT NULL::uuid, p_received numeric DEFAULT NULL::numeric, p_change numeric DEFAULT NULL::numeric) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
                                                                  if p_payments is null then p_payments := '[]'; end if;
                                                                    if jsonb_typeof(p_payments) <> 'array' or jsonb_array_length(p_payments) > 10 then raise exception 'Pagos no válidos'; end if;
                                                                      if v_global < 0 then raise exception 'Descuento no válido'; end if;
                                                                        if p_received is not null and (p_received < 0 or p_received > 100000000) then raise exception 'Efectivo recibido no válido'; end if;
                                                                          if p_change is not null and (p_change < 0 or p_change > 100000000) then raise exception 'Cambio no válido'; end if;
                                                                            v_can_discount := private.is_owner() or exists (select 1 from public.assignments a where a.user_id = v_uid and a.branch_id = p_branch and a.is_active and a.can_discount);
                                                                              for v_item in select * from jsonb_array_elements(p_items) loop
                                                                                  v_qty := (v_item->>'quantity')::integer;
                                                                                      if v_qty is null or v_qty < 1 or v_qty > 10000 then raise exception 'Cantidad no válida'; end if;
                                                                                          v_idisc := coalesce((v_item->>'discount')::numeric, 0);
                                                                                              if v_idisc < 0 then raise exception 'Descuento no válido'; end if;
                                                                                                  if v_idisc > 0 and not v_can_discount then raise exception 'Descuento no autorizado'; end if;
                                                                                                      v_variant := nullif(v_item->>'variant_id', '')::uuid;
                                                                                                          if v_variant is not null then
                                                                                                                select v.sale_price, left(p.name || case when v.size <> '' then ' ' || v.size else '' end || case when v.color <> '' then ' ' || v.color else '' end, 200) into v_price, v_desc from public.product_variants v join public.products p on p.id = v.product_id where v.id = v_variant and v.business_id = v_biz and v.is_active and p.is_active;
                                                                                                                      if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                            select c.cost_price, true into v_cost, v_known from public.variant_costs c where c.variant_id = v_variant and c.business_id = v_biz;
                                                                                                                                  if not found then v_cost := 0; v_known := false; end if;
                                                                                                                                      else
                                                                                                                                            v_price := (v_item->>'unit_price')::numeric;
                                                                                                                                                  if v_price is null or v_price < 5 or v_price > 100000000 then raise exception 'El precio mínimo de una venta rápida es $5'; end if;
                                                                                                                                                        v_desc := left(coalesce(nullif(trim(v_item->>'description'), ''), 'Venta rápida'), 200);
                                                                                                                                                              v_cost := 0; v_known := false; v_quick := v_quick + 1;
                                                                                                                                                                  end if;
                                                                                                                                                                      v_lt := round(v_qty * v_price - v_idisc, 2);
                                                                                                                                                                          if v_lt < 0 then raise exception 'Descuento mayor al importe'; end if;
                                                                                                                                                                              v_gross := v_gross + round(v_qty * v_price, 2);
                                                                                                                                                                                  v_item_disc := v_item_disc + v_idisc;
                                                                                                                                                                                      v_lines := v_lines || jsonb_build_object('variant_id', v_variant, 'description', v_desc, 'quantity', v_qty, 'unit_price', v_price, 'discount', v_idisc, 'line_total', v_lt, 'unit_cost', v_cost, 'cost_known', v_known);
                                                                                                                                                                                        end loop;
                                                                                                                                                                                          if v_global > 0 and not v_can_discount then raise exception 'Descuento no autorizado'; end if;
                                                                                                                                                                                            if v_global > v_gross - v_item_disc then raise exception 'Descuento mayor al importe'; end if;
                                                                                                                                                                                              v_discount := v_item_disc + v_global;
                                                                                                                                                                                                v_total := v_gross - v_discount;
                                                                                                                                                                                                  if v_total <= 0 then raise exception 'El total debe ser mayor a cero'; end if;
                                                                                                                                                                                                    for v_pay in select * from jsonb_array_elements(p_payments) loop
                                                                                                                                                                                                        v_amt := (v_pay->>'amount')::numeric;
                                                                                                                                                                                                            if v_amt is null or v_amt <= 0 or v_amt > 100000000 then raise exception 'Importe de pago no válido'; end if;
                                                                                                                                                                                                                if not exists (select 1 from public.payment_methods m where m.id = (v_pay->>'method_id')::uuid and m.business_id = v_biz and m.is_active) then raise exception 'Método no válido'; end if;
                                                                                                                                                                                                                    v_paid := v_paid + round(v_amt, 2);
                                                                                                                                                                                                                      end loop;
                                                                                                                                                                                                                        if v_paid > v_total then raise exception 'El pago excede el total'; end if;
                                                                                                                                                                                                                          v_credit := v_total - v_paid;
                                                                                                                                                                                                                            if p_customer is not null or v_credit > 0 then
                                                                                                                                                                                                                                if p_customer is null or not exists (select 1 from public.customers c where c.id = p_customer and c.branch_id = p_branch and c.is_active) then raise exception 'Cliente no válido para esta venta'; end if;
                                                                                                                                                                                                                                  end if;
                                                                                                                                                                                                                                    insert into public.branch_counters (branch_id, last_ticket) values (p_branch, 1) on conflict (branch_id) do update set last_ticket = public.branch_counters.last_ticket + 1 returning last_ticket into v_ticket;
                                                                                                                                                                                                                                      insert into public.sales (business_id, branch_id, session_id, cashier_id, customer_id, ticket_no, kind, subtotal, discount, total, paid_amount, credit_amount, note, idempotency_key, received_amount, change_amount) values (v_biz, p_branch, p_session, v_uid, p_customer, v_ticket, case when v_quick = v_cnt then 'quick' else 'normal' end, v_gross, v_discount, v_total, v_paid, v_credit, coalesce(p_note, ''), p_key, case when p_received is null then null else round(p_received, 2) end, case when p_change is null then null else round(p_change, 2) end) returning id into v_sale;
                                                                                                                                                                                                                                        for v_line in select * from jsonb_array_elements(v_lines) loop
                                                                                                                                                                                                                                            insert into public.sale_items (sale_id, business_id, branch_id, variant_id, description, quantity, unit_price, discount, line_total) values (v_sale, v_biz, p_branch, nullif(v_line->>'variant_id', '')::uuid, v_line->>'description', (v_line->>'quantity')::integer, (v_line->>'unit_price')::numeric, (v_line->>'discount')::numeric, (v_line->>'line_total')::numeric) returning id into v_item_id;
                                                                                                                                                                                                                                                insert into public.sale_item_costs (sale_item_id, business_id, unit_cost, cost_known) values (v_item_id, v_biz, (v_line->>'unit_cost')::numeric, (v_line->>'cost_known')::boolean);
                                                                                                                                                                                                                                                    if nullif(v_line->>'variant_id', '') is not null then
                                                                                                                                                                                                                                                          perform private.apply_stock_movement(p_branch, (v_line->>'variant_id')::uuid, -((v_line->>'quantity')::integer), 'sale_out', 'Venta #' || v_ticket, null, v_uid, null);
                                                                                                                                                                                                                                                              end if;
                                                                                                                                                                                                                                                                end loop;
                                                                                                                                                                                                                                                                  for v_pay in select * from jsonb_array_elements(p_payments) loop
                                                                                                                                                                                                                                                                      insert into public.sale_payments (sale_id, business_id, branch_id, payment_method_id, amount) values (v_sale, v_biz, p_branch, (v_pay->>'method_id')::uuid, round((v_pay->>'amount')::numeric, 2));
                                                                                                                                                                                                                                                                        end loop;
                                                                                                                                                                                                                                                                          if v_credit > 0 then
                                                                                                                                                                                                                                                                              insert into public.credits (sale_id, business_id, branch_id, customer_id, original_amount, balance) values (v_sale, v_biz, p_branch, p_customer, v_credit, v_credit);
                                                                                                                                                                                                                                                                                end if;
                                                                                                                                                                                                                                                                                  perform private.audit('sale', 'sales', v_sale, v_biz, p_branch, jsonb_build_object('ticket', v_ticket, 'total', v_total, 'paid', v_paid, 'credit', v_credit, 'customer_id', p_customer, 'session_id', p_session, 'received', p_received, 'change', p_change));
                                                                                                                                                                                                                                                                                    return v_sale;
                                                                                                                                                                                                                                                                                    end;
                                                                                                                                                                                                                                                                                    $$;

revoke all on function public.create_sale(uuid, uuid, jsonb, jsonb, uuid, numeric, text, uuid, numeric, numeric) from public, anon;
grant execute on function public.create_sale(uuid, uuid, jsonb, jsonb, uuid, numeric, text, uuid, numeric, numeric) to authenticated;
