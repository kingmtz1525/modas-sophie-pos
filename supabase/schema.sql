--
-- PostgreSQL database dump
--


-- Dumped from database version 17.11
-- Dumped by pg_dump version 17.12 (Ubuntu 17.12-1.pgdg26.04+1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: private; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA private;


--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA public;


--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: apply_stock_movement(uuid, uuid, integer, text, text, uuid, uuid, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.apply_stock_movement(p_branch uuid, p_variant uuid, p_delta integer, p_type text, p_note text, p_key uuid, p_user uuid, p_transfer uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_business uuid; v_allow boolean; v_qty integer; v_new integer;
begin
  if p_delta = 0 then raise exception 'La cantidad no puede ser cero'; end if;
  select b.business_id, b.allow_negative_stock into v_business, v_allow
    from public.branches b where b.id = p_branch and b.is_active;
  if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if not exists (select 1 from public.product_variants v
                 where v.id = p_variant and v.business_id = v_business and v.is_active) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  insert into public.stock_levels (branch_id, variant_id, business_id, quantity)
    values (p_branch, p_variant, v_business, 0)
    on conflict (branch_id, variant_id) do nothing;
  select s.quantity into v_qty from public.stock_levels s
    where s.branch_id = p_branch and s.variant_id = p_variant for update;
  v_new := v_qty + p_delta;
  if v_new < 0 and not v_allow then
    raise exception 'Existencias insuficientes' using errcode = '23514';
  end if;
  update public.stock_levels set quantity = v_new, updated_at = now()
    where branch_id = p_branch and variant_id = p_variant;
  insert into public.inventory_movements
    (business_id, branch_id, variant_id, movement_type, quantity_delta, quantity_after, note, transfer_id, idempotency_key, created_by)
  values (v_business, p_branch, p_variant, p_type, p_delta, v_new, coalesce(p_note, ''), p_transfer, p_key, p_user);
  return v_new;
end;
$$;


--
-- Name: audit(text, text, uuid, uuid, uuid, jsonb); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.audit(p_action text, p_entity text, p_id uuid, p_biz uuid, p_branch uuid, p_detail jsonb) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  insert into public.audit_log (user_id, business_id, branch_id, action, entity, entity_id, detail)
  values ((select auth.uid()), p_biz, p_branch, p_action, p_entity, p_id, coalesce(p_detail, '{}'::jsonb));
$$;


--
-- Name: audit_immutable(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.audit_immutable() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  raise exception 'Los registros de auditoría no se pueden modificar ni borrar';
end;
$$;


--
-- Name: audit_row_change(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.audit_row_change() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare j jsonb := to_jsonb(new); o jsonb; d jsonb; v_biz uuid; v_br uuid;
begin
  if tg_op = 'UPDATE' then
    o := to_jsonb(old);
    select coalesce(jsonb_object_agg(n.key, jsonb_build_object('old', o->n.key, 'new', n.value)), '{}'::jsonb)
      into d from jsonb_each(j) n where (o->n.key) is distinct from n.value;
    if d = '{}'::jsonb then return null; end if;
  else
    d := j;
  end if;
  v_biz := coalesce(nullif(j->>'business_id', '')::uuid, case when tg_table_name = 'businesses' then (j->>'id')::uuid end);
  v_br := coalesce(nullif(j->>'branch_id', '')::uuid, case when tg_table_name = 'branches' then (j->>'id')::uuid end);
  insert into public.audit_log (user_id, business_id, branch_id, action, entity, entity_id, detail)
  values ((select auth.uid()), v_biz, v_br, lower(tg_op), tg_table_name,
          nullif(coalesce(j->>'id', j->>'variant_id'), '')::uuid, d);
  return null;
end;
$$;


--
-- Name: cash_totals(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.cash_totals(p_session uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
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


--
-- Name: coupon_discount(text, numeric, numeric); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.coupon_discount(p_kind text, p_value numeric, p_subtotal numeric) RETURNS numeric
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
  select least(round(p_subtotal, 2),
    case when p_kind = 'percent' then round(p_subtotal * p_value / 100, 2)
         else round(p_value, 2) end)
$$;


--
-- Name: gross_up_surcharge(numeric, numeric, numeric, boolean); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.gross_up_surcharge(p_base numeric, p_fee_percent numeric, p_fee_fixed numeric, p_fee_iva boolean) RETURNS numeric
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
                                               select case
                                                   when p_fee_percent is null then 0::numeric
                                                       when 1 - (p_fee_percent / 100) * (case when p_fee_iva is false then 1 else 1.16 end) <= 0 then 0::numeric
                                                           else round(private.method_fee(p_base, p_fee_percent, p_fee_fixed, p_fee_iva)
                                                                          / (1 - (p_fee_percent / 100) * (case when p_fee_iva is false then 1 else 1.16 end)), 2) end;
                                                                          $$;


--
-- Name: handle_new_user(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', ''));
  return new;
end;
$$;


--
-- Name: has_branch_access(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.has_branch_access(p_branch uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select private.is_owner() or exists (
    select 1
    from public.assignments a
    join public.profiles p on p.id = a.user_id and p.is_active
    join public.branches b on b.id = a.branch_id and b.is_active
    join public.businesses biz on biz.id = a.business_id and biz.is_active
    where a.user_id = (select auth.uid()) and a.is_active and a.branch_id = p_branch
  );
$$;


--
-- Name: has_business_access(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.has_business_access(p_business uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select private.is_owner() or exists (
    select 1
    from public.assignments a
    join public.profiles p on p.id = a.user_id and p.is_active
    join public.branches b on b.id = a.branch_id and b.is_active
    join public.businesses biz on biz.id = a.business_id and biz.is_active
    where a.user_id = (select auth.uid()) and a.is_active and a.business_id = p_business
  );
$$;


--
-- Name: has_password_session(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.has_password_session() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
                                                                       select exists (
                                                                           select 1
                                                                                 from jsonb_array_elements(coalesce((select auth.jwt()) -> 'amr', '[]'::jsonb)) a
                                                                                      where a = '"password"'::jsonb
                                                                                              or a ->> 'method' = 'password');
                                                                                              $$;


--
-- Name: is_owner(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.is_owner() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.is_owner and p.is_active
  );
$$;


--
-- Name: item_state(uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.item_state(p_item uuid) RETURNS TABLE(qty_left integer, value_done numeric)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select i.quantity
           - (coalesce((select sum(ri.quantity) from public.sale_return_items ri where ri.sale_item_id = i.id), 0)
              + coalesce((select count(*) from public.sale_exchanges e where e.sale_item_id = i.id), 0))::integer,
         coalesce((select sum(ri.amount) from public.sale_return_items ri where ri.sale_item_id = i.id), 0)
           + coalesce((select sum(e.original_value) from public.sale_exchanges e where e.sale_item_id = i.id), 0)
  from public.sale_items i where i.id = p_item;
$$;


--
-- Name: method_fee(numeric, numeric, numeric, boolean); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.method_fee(p_amount numeric, p_fee_percent numeric, p_fee_fixed numeric, p_fee_iva boolean) RETURNS numeric
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $$
              select case when p_fee_percent is null then 0::numeric
                  else round((p_amount * p_fee_percent / 100 + coalesce(p_fee_fixed, 0))
                                 * (case when p_fee_iva is false then 1 else 1.16 end), 2) end;
                                 $$;


--
-- Name: online_stock_move(uuid, uuid, integer, text, text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.online_stock_move(p_branch uuid, p_variant uuid, p_delta integer, p_type text, p_note text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_biz uuid; v_qty integer; v_new integer;
begin
  select business_id into v_biz from public.branches where id = p_branch;
  insert into public.stock_levels (branch_id, variant_id, business_id, quantity)
    values (p_branch, p_variant, v_biz, 0)
    on conflict (branch_id, variant_id) do nothing;
  select quantity into v_qty from public.stock_levels
    where branch_id = p_branch and variant_id = p_variant for update;
  v_new := v_qty + p_delta;
  if v_new < 0 then
    raise exception 'Existencias insuficientes' using errcode = '23514';
  end if;
  update public.stock_levels set quantity = v_new, updated_at = now()
    where branch_id = p_branch and variant_id = p_variant;
  insert into public.inventory_movements
    (business_id, branch_id, variant_id, movement_type, quantity_delta,
     quantity_after, note, created_by)
  values (v_biz, p_branch, p_variant, p_type, p_delta, v_new,
          coalesce(p_note, ''), (select auth.uid()));
end;
$$;


--
-- Name: process_return(uuid, jsonb, text, text, uuid, uuid, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.process_return(p_sale uuid, p_lines jsonb, p_kind text, p_reason text, p_method uuid, p_session uuid, p_key uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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


--
-- Name: seed_payment_methods(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.seed_payment_methods() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  insert into public.payment_methods (business_id, name, kind) values
    (new.id, 'Efectivo', 'cash'), (new.id, 'Tarjeta', 'card'), (new.id, 'Transferencia', 'transfer');
  return new;
end;
$$;


--
-- Name: set_updated_at(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
                                                                                              begin
                                                                                                new.updated_at = now();
                                                                                                  return new;
                                                                                                  end;
                                                                                                  $$;


--
-- Name: store_pin(uuid, text, uuid); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.store_pin(p_user uuid, p_pin text, p_by uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO ''
    AS $$
  insert into public.employee_pins (user_id, pin_hash, updated_by)
  values (p_user, extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), p_by)
  on conflict (user_id) do update
    set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null, disabled = false,
        updated_at = now(), updated_by = excluded.updated_by;
$$;


--
-- Name: sync_finance_debt_paid(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.sync_finance_debt_paid() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
  v_debt uuid := case when TG_OP = 'DELETE' then old.debt_id else new.debt_id end;
begin
  update public.finance_debts d
     set paid = (select coalesce(sum(p.amount), 0)
                   from public.finance_debt_payments p
                  where p.debt_id = v_debt)
   where d.id = v_debt;
  return case when TG_OP = 'DELETE' then old else new end;
end;
$$;


--
-- Name: sync_finance_loan_paid(); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.sync_finance_loan_paid() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
  v_loan uuid := case when TG_OP = 'DELETE' then old.loan_id else new.loan_id end;
begin
  update public.finance_loans l
     set paid = (select coalesce(sum(p.amount), 0)
                   from public.finance_loan_payments p
                  where p.loan_id = v_loan)
   where l.id = v_loan;
  return case when TG_OP = 'DELETE' then old else new end;
end;
$$;


--
-- Name: valid_pin(text); Type: FUNCTION; Schema: private; Owner: -
--

CREATE FUNCTION private.valid_pin(p text) RETURNS boolean
    LANGUAGE sql IMMUTABLE
    SET search_path TO ''
    AS $_$
  select p ~ '^[0-9]{4,6}$' and p !~ '^(.)\1+$'
     and p not in ('1234','4321','0123','1212','2580','12345','54321','01234','123456','654321','012345','112233');
$_$;


--
-- Name: adjust_stock(uuid, uuid, integer, text, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.adjust_stock(p_branch uuid, p_variant uuid, p_delta integer, p_type text, p_note text DEFAULT ''::text, p_key uuid DEFAULT NULL::uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  declare v_uid uuid := (select auth.uid()); v_existing integer; v_after integer; v_biz uuid;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  begin
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      if p_type not in ('initial', 'purchase_in', 'adjustment') then raise exception 'Tipo de movimiento no válido'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        if p_key is not null then
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                select m.quantity_after into v_existing from public.inventory_movements m where m.created_by = v_uid and m.idempotency_key = p_key;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    if found then return v_existing; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        v_after := private.apply_stock_movement(p_branch, p_variant, p_delta, p_type, p_note, p_key, v_uid, null);
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          select business_id into v_biz from public.branches where id = p_branch;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            perform private.audit('adjust_stock', 'inventory_movements', p_variant, v_biz, p_branch, jsonb_build_object('delta', p_delta, 'type', p_type, 'after', v_after, 'note', coalesce(p_note, '')));
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              return v_after;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              end;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              $$;


--
-- Name: cancel_sale(uuid, text, uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cancel_sale(p_sale uuid, p_reason text, p_refund_method uuid DEFAULT NULL::uuid, p_session uuid DEFAULT NULL::uuid, p_key uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  return private.process_return(p_sale, null, 'cancel', p_reason, p_refund_method, p_session, p_key);
end;
$$;


--
-- Name: cash_session_summary(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cash_session_summary(p_session uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_uid uuid := (select auth.uid()); s public.cash_sessions%rowtype; t jsonb;
begin
  select * into s from public.cash_sessions where id = p_session;
  if not found or v_uid is null or not private.has_branch_access(s.branch_id)
     or (s.cashier_id <> v_uid and not private.is_owner()) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  t := private.cash_totals(p_session);
  if not private.is_owner() then
    t := t - 'expected';
    return t || jsonb_build_object('counted', s.counted_amount, 'difference', null);
  end if;
  return t || jsonb_build_object('counted', s.counted_amount, 'difference', s.difference);
end;
$$;


--
-- Name: checador_bootstrap(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.checador_bootstrap() RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
                                                                                                                                                              declare
                                                                                                                                                                v_uid uuid := auth.uid();
                                                                                                                                                                  v_email text := coalesce((auth.jwt() ->> 'email'), '');
                                                                                                                                                                    v_level text;
                                                                                                                                                                      v_count int;
                                                                                                                                                                      begin
                                                                                                                                                                        if v_uid is null then
                                                                                                                                                                            raise exception 'not authenticated';
                                                                                                                                                                              end if;
                                                                                                                                                                                select level into v_level
                                                                                                                                                                                  from public.checador_users where user_id = v_uid;
                                                                                                                                                                                    if found then
                                                                                                                                                                                        return v_level;
                                                                                                                                                                                          end if;
                                                                                                                                                                                            select count(*) into v_count from public.checador_users;
                                                                                                                                                                                              insert into public.checador_users (user_id, level, name)
                                                                                                                                                                                                values (v_uid, case when v_count = 0 then 'dueno' else 'checador' end, v_email);
                                                                                                                                                                                                  return case when v_count = 0 then 'dueno' else 'checador' end;
                                                                                                                                                                                                  end;
                                                                                                                                                                                                  $$;


--
-- Name: checador_can_access_route(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.checador_can_access_route(p_route_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
        select public.checador_is_boss() or exists (
            select 1 from public.checador_route_access
                where user_id = auth.uid() and route_id = p_route_id
                  );
                  $$;


--
-- Name: checador_can_edit_route(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.checador_can_edit_route(p_route_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
                    select public.checador_is_owner() or (
                        public.checador_my_level() = 'checador' and exists (
                              select 1 from public.checador_route_access
                                    where user_id = auth.uid() and route_id = p_route_id
                                        )
                                          );
                                          $$;


--
-- Name: checador_can_see_driver(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.checador_can_see_driver(p_driver_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
                                                                                            select public.checador_is_boss()
                                                                                                or exists (
                                                                                                      select 1 from public.checador_drivers d
                                                                                                            where d.id = p_driver_id and d.user_id = auth.uid()
                                                                                                                )
                                                                                                                    or exists (
                                                                                                                          select 1 from public.checador_units u
                                                                                                                                where u.driver_id = p_driver_id and public.checador_can_see_unit(u.id)
                                                                                                                                    )
                                                                                                                                        or exists (
                                                                                                                                              select 1 from public.checador_role_items i
                                                                                                                                                    join public.checador_roles r on r.id = i.role_id
                                                                                                                                                          where i.driver_id = p_driver_id and public.checador_can_access_route(r.route_id)
                                                                                                                                                              );
                                                                                                                                                              $$;


--
-- Name: checador_can_see_unit(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.checador_can_see_unit(p_unit_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
                                            select public.checador_is_boss()
                                                or exists (
                                                      select 1 from public.checador_units u
                                                            where u.id = p_unit_id and u.user_id = auth.uid()
                                                                )
                                                                    or exists (
                                                                          select 1 from public.checador_role_items i
                                                                                join public.checador_roles r on r.id = i.role_id
                                                                                      where i.unit_id = p_unit_id and public.checador_can_access_route(r.route_id)
                                                                                          );
                                                                                          $$;


--
-- Name: checador_is_boss(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.checador_is_boss() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
      select public.checador_my_level() in ('dueno', 'jefe');
      $$;


--
-- Name: checador_is_owner(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.checador_is_owner() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
    select public.checador_my_level() = 'dueno';
    $$;


--
-- Name: checador_my_level(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.checador_my_level() RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  select level from public.checador_users where user_id = auth.uid();
  $$;


--
-- Name: clear_employee_pin(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.clear_employee_pin(p_user uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  delete from public.employee_pins where user_id = p_user;
  update public.employee_devices set revoked_at = coalesce(revoked_at, now()) where user_id = p_user;
  perform private.audit('clear_pin', 'employee_pins', p_user, null, null, '{}'::jsonb);
end;
$$;


--
-- Name: close_cash_session(uuid, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.close_cash_session(p_session uuid, p_counted numeric) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: quiniela_participants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quiniela_participants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    round_id uuid NOT NULL,
    name text NOT NULL,
    phone text,
    paid boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    submitted_at timestamp with time zone,
    payment_status text DEFAULT 'pendiente'::text NOT NULL,
    CONSTRAINT quiniela_participants_payment_status_check CHECK ((payment_status = ANY (ARRAY['pendiente'::text, 'confirmado'::text])))
);


--
-- Name: confirm_quiniela_payment(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.confirm_quiniela_payment(participant_id uuid) RETURNS public.quiniela_participants
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
                                              declare
                                                v_row public.quiniela_participants;
                                                begin
                                                  update public.quiniela_participants
                                                       set payment_status = 'confirmado'
                                                          where id = participant_id
                                                            returning * into v_row;
                                                              if v_row is null then
                                                                  raise exception 'participante no encontrado';
                                                                    end if;
                                                                      return v_row;
                                                                      end;
                                                                      $$;


--
-- Name: create_exchange(uuid, uuid, integer, uuid, uuid, jsonb, uuid, numeric, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_exchange(p_branch uuid, p_session uuid, p_ticket integer, p_original_variant uuid, p_new_variant uuid, p_payments jsonb DEFAULT '[]'::jsonb, p_key uuid DEFAULT NULL::uuid, p_surcharge numeric DEFAULT 0, p_owner_override boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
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
                                                                                                                                                                                                                                                                                                   v_fee := v_fee + private.method_fee(round(v_amt, 2), v_fee_pct, v_fee_fix, v_fee_iva);
                                                                                                                                                                                                                                                                                                         if v_fee_pct is not null then
                                                                                                                                                                                                                                                                                                                 v_fee_pays := v_fee_pays + 1;
                                                                                                                                                                                                                                                                                                                         v_pay_fee_pct := v_fee_pct; v_pay_fee_fix := v_fee_fix; v_pay_fee_iva := v_fee_iva;
                                                                                                                                                                                                                                                                                                                               end if;
                                                                                                                                                                                                                                                                                                                                     v_paid := v_paid + round(v_amt, 2);
                                                                                                                                                                                                                                                                                                                                         end loop;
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
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             insert into public.sale_exchange_payments (exchange_id, business_id, branch_id, payment_method_id, amount,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       base_amount, surcharge_amount, fee_amount)
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               values (v_id, v_biz, p_branch, (v_pay->>'method_id')::uuid, round((v_pay->>'amount')::numeric, 2),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         round((v_pay->>'amount')::numeric, 2) - case when jsonb_array_length(p_payments) = 1 then v_surcharge else 0 end,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   case when jsonb_array_length(p_payments) = 1 then v_surcharge else 0 end,
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             private.method_fee(round((v_pay->>'amount')::numeric, 2), v_fee_pct, v_fee_fix, v_fee_iva));
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 end loop;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   end if;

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


--
-- Name: create_online_order(text, text, text, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_online_order(p_slug text, p_name text, p_phone text, p_items jsonb, p_delivery jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  -- Configuración por defecto de la fase 2.
  c_hold_hours constant integer := 24;
  c_max_lines constant integer := 20;
  c_max_qty_line constant integer := 10;
  c_max_open_new constant integer := 3;
  v_biz public.businesses%rowtype;
  v_name text := trim(coalesce(p_name, ''));
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_item jsonb; v_variant uuid; v_qty integer;
  v_price numeric; v_pname text; v_label text;
  v_total numeric := 0; v_subtotal numeric := 0; v_order uuid;
  v_method text := coalesce(nullif(trim(p_delivery->>'method'), ''), 'punto');
  v_zone public.delivery_zones%rowtype; v_fee numeric := 0;
  v_address text := left(trim(coalesce(p_delivery->>'address', '')), 300);
  v_reference text := left(trim(coalesce(p_delivery->>'reference', '')), 200); v_folio text; v_prefix text;
  v_stock integer; v_left integer; alloc record; v_try integer;
  v_coupon_code text := upper(trim(coalesce(p_delivery->>'coupon_code', '')));
  v_coupon public.coupons%rowtype; v_discount numeric := 0;
  v_free_from numeric;
  v_mode text; v_closes timestamptz; v_branch uuid;
  v_lines jsonb := '[]'::jsonb;
begin
  perform public.release_expired_online_orders();
  select * into v_biz from public.businesses
    where slug = lower(trim(coalesce(p_slug, ''))) and is_active;
  if not found then raise exception 'Esta tienda no está disponible'; end if;
  if length(v_name) < 2 or length(v_name) > 80 then
    raise exception 'Escribe tu nombre para hacer el pedido';
  end if;
  if length(v_phone) = 12 and left(v_phone, 2) = '52' then v_phone := right(v_phone, 10); end if;
  if length(v_phone) <> 10 then
    raise exception 'Escribe tu WhatsApp a 10 dígitos';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > c_max_lines then
    raise exception 'Tu pedido no es válido, revisa los productos';
  end if;

  -- Un solo pedido a la vez por teléfono+negocio: el límite anti-abuso y el
  -- descuento de stock quedan serializados.
  -- Entrega: el costo sale de la zona en el servidor, nunca del cliente.
  -- Sin p_delivery (tienda vieja en caché) queda punto acordado sin costo.
  if v_method not in ('punto','domicilio','paqueteria') then
    raise exception 'Elige cómo quieres recibir tu pedido';
  end if;
  if nullif(trim(coalesce(p_delivery->>'zone_id', '')), '') is not null then
    begin
      select * into v_zone from public.delivery_zones
        where id = (p_delivery->>'zone_id')::uuid
          and business_id = v_biz.id and is_active;
    exception when others then
      raise exception 'Elige cómo quieres recibir tu pedido';
    end;
    if not found or v_zone.method <> v_method then
      raise exception 'Elige cómo quieres recibir tu pedido';
    end if;
    v_fee := v_zone.fee;
  elsif v_method <> 'punto' then
    raise exception 'Elige cómo quieres recibir tu pedido';
  end if;
  if v_method in ('domicilio','paqueteria') and length(v_address) < 10 then
    raise exception 'Escribe tu dirección completa (calle, número y colonia) para la entrega';
  end if;
  if v_method = 'punto' then v_address := ''; v_reference := ''; end if;

  perform pg_advisory_xact_lock(hashtextextended(v_biz.id::text || v_phone, 0));
  if (select count(*) from public.online_orders
      where business_id = v_biz.id and customer_phone = v_phone and status = 'nuevo')
     >= c_max_open_new then
    raise exception 'Ya tienes % pedidos en espera de anticipo. Confirma uno por WhatsApp antes de hacer otro.', c_max_open_new;
  end if;

  -- Valida líneas y junta el detalle con precio del servidor.
  for v_item in select * from jsonb_array_elements(p_items) loop
    begin
      v_variant := (v_item->>'variant_id')::uuid;
      v_qty := (v_item->>'qty')::integer;
    exception when others then
      raise exception 'Tu pedido no es válido, revisa los productos';
    end;
    if v_qty is null or v_qty < 1 or v_qty > c_max_qty_line then
      raise exception 'Cantidad no válida en tu pedido';
    end if;
    if exists (select 1 from jsonb_array_elements(v_lines) l
               where (l->>'variant_id')::uuid = v_variant) then
      raise exception 'Tu pedido trae un producto repetido, revisa las cantidades';
    end if;
    select coalesce(p.online_price, v.sale_price), p.name,
           trim(both ' ·' from concat_ws(' · ', nullif(v.size, ''), nullif(v.color, ''))),
           p.sale_mode, p.preorder_closes_at
      into v_price, v_pname, v_label, v_mode, v_closes
      from public.product_variants v
      join public.products p on p.id = v.product_id
      where v.id = v_variant and v.business_id = v_biz.id
        and v.is_active and p.is_active and p.online_published;
    if not found then
      raise exception 'Un producto de tu pedido ya no está disponible en línea';
    end if;
    if v_mode = 'preventa' and v_closes is not null and v_closes <= now() then
      raise exception 'La preventa de % ya cerró. Quítalo de tu pedido e inténtalo otra vez.',
        v_pname;
    end if;
    v_subtotal := v_subtotal + round(v_price * v_qty, 2);
    v_lines := v_lines || jsonb_build_object(
      'variant_id', v_variant, 'qty', v_qty, 'unit_price', v_price,
      'product_name', v_pname, 'variant_label', v_label,
      'is_preorder', v_mode = 'preventa');
  end loop;
  if v_subtotal <= 0 then raise exception 'Tu pedido no es válido, revisa los productos'; end if;

  -- Cupón: se revalida en el servidor con lock y consume un uso aquí
  -- mismo; si el pedido se cancela o vence, el uso se devuelve.
  if v_coupon_code <> '' then
    select * into v_coupon from public.coupons
      where business_id = v_biz.id and code = v_coupon_code for update;
    if not found or not v_coupon.is_active then
      raise exception 'Ese cupón no existe o ya no está activo. Quítalo e inténtalo otra vez.';
    end if;
    if v_coupon.expires_at is not null and v_coupon.expires_at < now() then
      raise exception 'Ese cupón ya venció. Quítalo e inténtalo otra vez.';
    end if;
    if v_coupon.max_uses is not null and v_coupon.used_count >= v_coupon.max_uses then
      raise exception 'Ese cupón ya se agotó. Quítalo e inténtalo otra vez.';
    end if;
    if v_subtotal < v_coupon.min_subtotal then
      raise exception 'Ese cupón aplica en compras desde $% de productos.',
        trim(to_char(v_coupon.min_subtotal, 'FM999999990.00'));
    end if;
    v_discount := private.coupon_discount(v_coupon.kind, v_coupon.value, v_subtotal);
    update public.coupons set used_count = used_count + 1 where id = v_coupon.id;
  end if;

  -- Envío gratis a domicilio desde el umbral que fijó el dueño
  -- (productos menos descuento). Paquetería y punto no cambian.
  select free_shipping_from into v_free_from
    from public.business_payment_info where business_id = v_biz.id;
  if v_method = 'domicilio' and v_free_from is not null
     and v_subtotal - v_discount >= v_free_from then
    v_fee := 0;
  end if;
  v_total := v_subtotal - v_discount + v_fee;

  -- Folio único por negocio, sin caracteres que se confundan al dictarlo.
  v_prefix := case v_biz.slug when 'modas-sophie' then 'MS'
                              when 'sophie-phone' then 'SP'
                              when 'sophie-accesorios' then 'SA' else 'PD' end;
  for v_try in 1..20 loop
    v_folio := v_prefix || '-' || (
      select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
        1 + floor(random() * 32)::integer, 1), '')
      from generate_series(1, 6));
    exit when not exists (select 1 from public.online_orders
                          where business_id = v_biz.id and folio = v_folio);
  end loop;

  insert into public.online_orders
    (business_id, folio, customer_name, customer_phone, status, subtotal,
     delivery_method, delivery_zone_id, delivery_fee, delivery_address,
     delivery_reference, coupon_code, discount, total, expires_at)
  values (v_biz.id, v_folio, v_name, v_phone, 'nuevo', v_subtotal,
          v_method, v_zone.id, v_fee, v_address, v_reference,
          v_coupon_code, v_discount, v_total,
          now() + make_interval(hours => c_hold_hours))
  returning id into v_order;

  -- Reserva: bloquea las filas de stock y descuenta, Principal primero y
  -- luego la sucursal con más existencia.
  for v_item in select * from jsonb_array_elements(v_lines) loop
    v_variant := (v_item->>'variant_id')::uuid;
    v_left := (v_item->>'qty')::integer;
    if coalesce((v_item->>'is_preorder')::boolean, false) then
      -- Preventa: sin stock que apartar; el renglón queda en Principal
      -- marcado is_preorder y cuenta para la meta mientras el pedido
      -- no se cancele.
      select id into v_branch from public.branches
        where business_id = v_biz.id and is_active
        order by (name = 'Principal') desc, created_at limit 1;
      if v_branch is null then
        raise exception 'Esta tienda no está disponible';
      end if;
      insert into public.online_order_items
        (order_id, business_id, branch_id, variant_id, product_name,
         variant_label, qty, unit_price, is_preorder)
      values (v_order, v_biz.id, v_branch, v_variant,
              v_item->>'product_name', v_item->>'variant_label', v_left,
              (v_item->>'unit_price')::numeric, true);
      continue;
    end if;
    perform 1 from public.stock_levels
      where variant_id = v_variant and business_id = v_biz.id
      order by branch_id for update;
    select coalesce(sum(quantity), 0) into v_stock from public.stock_levels
      where variant_id = v_variant and business_id = v_biz.id;
    if v_stock < v_left then
      raise exception 'Ya no hay existencias suficientes de %. Actualiza el catálogo e inténtalo otra vez.',
        v_item->>'product_name';
    end if;
    for alloc in
      select s.branch_id, s.quantity
      from public.stock_levels s
      join public.branches b on b.id = s.branch_id and b.is_active
      where s.variant_id = v_variant and s.business_id = v_biz.id and s.quantity > 0
      order by (b.name = 'Principal') desc, s.quantity desc
    loop
      exit when v_left <= 0;
      v_qty := least(v_left, alloc.quantity);
      perform private.online_stock_move(alloc.branch_id, v_variant, -v_qty,
        'online_reserve_out', 'Pedido en línea ' || v_folio);
      insert into public.online_order_items
        (order_id, business_id, branch_id, variant_id, product_name, variant_label, qty, unit_price)
      values (v_order, v_biz.id, alloc.branch_id, v_variant,
              v_item->>'product_name', v_item->>'variant_label', v_qty,
              (v_item->>'unit_price')::numeric);
      v_left := v_left - v_qty;
    end loop;
    if v_left > 0 then
      raise exception 'Ya no hay existencias suficientes de %. Actualiza el catálogo e inténtalo otra vez.',
        v_item->>'product_name';
    end if;
  end loop;

  return jsonb_build_object(
    'id', v_order, 'folio', v_folio, 'subtotal', v_subtotal,
    'delivery_fee', v_fee, 'coupon_code', v_coupon_code,
    'discount', v_discount, 'total', v_total,
    'has_preorder', coalesce((
      select bool_or((l->>'is_preorder')::boolean)
      from jsonb_array_elements(v_lines) l), false),
    'expires_at', now() + make_interval(hours => c_hold_hours));
end;
$_$;


--
-- Name: create_product(uuid, uuid, text, text, uuid, text, text[], text, jsonb, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_product(p_business uuid, p_branch uuid, p_name text, p_brand text, p_category uuid, p_new_category text, p_models text[], p_description text, p_variants jsonb, p_product uuid DEFAULT NULL::uuid, p_key uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_uid uuid := (select auth.uid());
  v_prod uuid := p_product; v_cat uuid := p_category; v_it jsonb; v_var uuid;
  v_sku text; v_price numeric; v_cost numeric; v_min integer; v_qty integer;
  v_need_branch boolean := false; v_count integer := 0;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if not exists (select 1 from public.businesses b where b.id = p_business and b.is_active) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if p_key is not null then
    perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
    select a.entity_id into v_prod from public.audit_log a
      where a.action = 'create_product' and a.user_id = v_uid and a.detail ->> 'key' = p_key::text limit 1;
    if found then return v_prod; end if;
    v_prod := p_product;
  end if;
  if p_variants is null or jsonb_typeof(p_variants) <> 'array' or jsonb_array_length(p_variants) not between 1 and 100 then
    raise exception 'Agrega entre 1 y 100 variantes';
  end if;
  for v_it in select * from jsonb_array_elements(p_variants) loop
    if coalesce((v_it ->> 'quantity')::integer, 0) > 0 then v_need_branch := true; end if;
  end loop;
  if v_need_branch and not exists (select 1 from public.branches b where b.id = p_branch and b.business_id = p_business and b.is_active) then
    raise exception 'Elige una sucursal válida para la existencia inicial';
  end if;
  if v_prod is null then
    if p_name is null or length(trim(p_name)) not between 1 and 120 then raise exception 'Escribe el nombre del producto'; end if;
    if p_new_category is not null and length(trim(p_new_category)) > 0 then
      if length(trim(p_new_category)) > 80 then raise exception 'El nombre de la categoría es demasiado largo'; end if;
      insert into public.categories (business_id, name) values (p_business, trim(p_new_category))
        on conflict (business_id, name) do nothing;
      select c.id into v_cat from public.categories c where c.business_id = p_business and c.name = trim(p_new_category);
    elsif v_cat is not null and not exists (select 1 from public.categories c where c.id = v_cat and c.business_id = p_business) then
      raise exception 'Operación no permitida' using errcode = '42501';
    end if;
    insert into public.products (business_id, category_id, name, brand, compatible_models, description)
      values (p_business, v_cat, trim(p_name), left(coalesce(trim(p_brand), ''), 80), coalesce(p_models, '{}'), left(coalesce(trim(p_description), ''), 500))
      returning id into v_prod;
  elsif not exists (select 1 from public.products p where p.id = v_prod and p.business_id = p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  for v_it in select * from jsonb_array_elements(p_variants) loop
    v_sku := nullif(trim(coalesce(v_it ->> 'sku', '')), '');
    v_price := (v_it ->> 'sale_price')::numeric;
    v_cost := nullif(v_it ->> 'cost', '')::numeric;
    v_min := coalesce((v_it ->> 'min_stock')::integer, 0);
    v_qty := coalesce((v_it ->> 'quantity')::integer, 0);
    if v_sku is not null and length(v_sku) > 60 then raise exception 'El SKU no puede tener más de 60 caracteres'; end if;
    if v_price is null or v_price < 0 or v_price > 1000000000 then raise exception 'Precio no válido en la variante %', coalesce(v_sku, 'sin SKU'); end if;
    if v_cost is not null and (v_cost < 0 or v_cost > 1000000000) then raise exception 'Costo no válido en la variante %', coalesce(v_sku, 'sin SKU'); end if;
    if v_min < 0 or v_qty < 0 or v_qty > 100000 then raise exception 'Cantidad o mínimo no válido en la variante %', coalesce(v_sku, 'sin SKU'); end if;
    begin
      insert into public.product_variants (business_id, product_id, sku, size, color, sale_price, min_stock)
        values (p_business, v_prod, v_sku, left(coalesce(trim(v_it ->> 'size'), ''), 30), left(coalesce(trim(v_it ->> 'color'), ''), 40), round(v_price, 2), v_min)
        returning id into v_var;
    exception when unique_violation then
      raise exception 'El SKU % ya existe en este negocio', v_sku;
    end;
    if v_cost is not null then
      insert into public.variant_costs (variant_id, business_id, cost_price, updated_by) values (v_var, p_business, round(v_cost, 2), v_uid);
    end if;
    if v_qty > 0 then
      perform private.apply_stock_movement(p_branch, v_var, v_qty, 'initial', 'Existencia inicial al registrar el producto', null, v_uid, null);
    end if;
    v_count := v_count + 1;
  end loop;
  perform private.audit('create_product', 'products', v_prod, p_business, case when v_need_branch then p_branch end,
    jsonb_build_object('key', p_key, 'variants', v_count, 'new_product', p_product is null, 'name', left(coalesce(p_name, ''), 120)));
  return v_prod;
end;
$$;


--
-- Name: create_purchase(uuid, uuid, date, jsonb, text, text, boolean, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_purchase(p_branch uuid, p_supplier uuid, p_date date, p_items jsonb, p_ref text DEFAULT ''::text, p_note text DEFAULT ''::text, p_update_costs boolean DEFAULT true, p_key uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                                                                                                                                                                                                    declare
                                                                                                                                                                                                                                                      v_uid uuid := (select auth.uid()); v_biz uuid; v_id uuid; v_it jsonb; v_qty integer; v_cost numeric;
                                                                                                                                                                                                                                                        v_total numeric := 0;
                                                                                                                                                                                                                                                        begin
                                                                                                                                                                                                                                                          if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                            select business_id into v_biz from public.branches where id = p_branch and is_active;
                                                                                                                                                                                                                                                              if v_biz is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                if p_supplier is not null and not exists (select 1 from public.suppliers s where s.id = p_supplier and s.business_id = v_biz and s.is_active) then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) not between 1 and 200 then raise exception 'Artículos no válidos'; end if;
                                                                                                                                                                                                                                                                    if p_key is not null then
                                                                                                                                                                                                                                                                        perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
                                                                                                                                                                                                                                                                            select id into v_id from public.purchases where created_by = v_uid and idempotency_key = p_key;
                                                                                                                                                                                                                                                                                if found then return v_id; end if;
                                                                                                                                                                                                                                                                                  end if;
                                                                                                                                                                                                                                                                                    for v_it in select * from jsonb_array_elements(p_items) loop
                                                                                                                                                                                                                                                                                        v_qty := (v_it->>'quantity')::integer; v_cost := (v_it->>'unit_cost')::numeric;
                                                                                                                                                                                                                                                                                            if v_qty is null or v_qty < 1 or v_qty > 10000 or v_cost is null or v_cost < 0 or v_cost > 100000000 then raise exception 'Artículo de compra no válido'; end if;
                                                                                                                                                                                                                                                                                                v_total := v_total + round(v_qty * v_cost, 2);
                                                                                                                                                                                                                                                                                                  end loop;
                                                                                                                                                                                                                                                                                                    insert into public.purchases (business_id, branch_id, supplier_id, invoice_ref, purchase_date, total, note, idempotency_key, created_by) values (v_biz, p_branch, p_supplier, coalesce(p_ref, ''), coalesce(p_date, (now() at time zone 'America/Mexico_City')::date), v_total, coalesce(p_note, ''), p_key, v_uid) returning id into v_id;
                                                                                                                                                                                                                                                                                                      for v_it in select * from jsonb_array_elements(p_items) loop
                                                                                                                                                                                                                                                                                                          v_qty := (v_it->>'quantity')::integer; v_cost := round((v_it->>'unit_cost')::numeric, 2);
                                                                                                                                                                                                                                                                                                              insert into public.purchase_items (purchase_id, business_id, branch_id, variant_id, quantity, unit_cost, line_total) values (v_id, v_biz, p_branch, (v_it->>'variant_id')::uuid, v_qty, v_cost, round(v_qty * v_cost, 2));
                                                                                                                                                                                                                                                                                                                  perform private.apply_stock_movement(p_branch, (v_it->>'variant_id')::uuid, v_qty, 'purchase_in', left('Compra ' || coalesce(p_ref, ''), 300), null, v_uid, null);
                                                                                                                                                                                                                                                                                                                      if p_update_costs then
                                                                                                                                                                                                                                                                                                                            insert into public.variant_costs (variant_id, business_id, cost_price, updated_by) values ((v_it->>'variant_id')::uuid, v_biz, v_cost, v_uid) on conflict (variant_id) do update set cost_price = excluded.cost_price, updated_at = now(), updated_by = excluded.updated_by;
                                                                                                                                                                                                                                                                                                                                end if;
                                                                                                                                                                                                                                                                                                                                  end loop;
                                                                                                                                                                                                                                                                                                                                    perform private.audit('purchase', 'purchases', v_id, v_biz, p_branch, jsonb_build_object('total', v_total, 'supplier_id', p_supplier, 'ref', coalesce(p_ref, ''), 'update_costs', p_update_costs));
                                                                                                                                                                                                                                                                                                                                      return v_id;
                                                                                                                                                                                                                                                                                                                                      end;
                                                                                                                                                                                                                                                                                                                                      $$;


--
-- Name: create_sale(uuid, uuid, jsonb, jsonb, uuid, numeric, text, uuid, numeric, numeric, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.create_sale(p_branch uuid, p_session uuid, p_items jsonb, p_payments jsonb, p_customer uuid DEFAULT NULL::uuid, p_discount numeric DEFAULT 0, p_note text DEFAULT ''::text, p_key uuid DEFAULT NULL::uuid, p_received numeric DEFAULT NULL::numeric, p_change numeric DEFAULT NULL::numeric, p_surcharge numeric DEFAULT 0) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
    declare
      v_uid uuid := (select auth.uid());
      v_biz uuid; s public.cash_sessions%rowtype; v_sale uuid; v_existing uuid;
      v_item jsonb; v_pay jsonb; v_lines jsonb := '[]'::jsonb; v_line jsonb;
      v_variant uuid; v_qty integer; v_price numeric; v_idisc numeric; v_desc text; v_cost numeric; v_known boolean;
      v_gross numeric := 0; v_item_disc numeric := 0; v_lt numeric; v_discount numeric; v_total numeric;
      v_paid numeric := 0; v_credit numeric; v_quick integer := 0; v_cnt integer;
      v_ticket integer; v_item_id uuid; v_can_discount boolean; v_method uuid; v_amt numeric;
      v_global numeric := coalesce(p_discount, 0);
      v_surcharge numeric := coalesce(p_surcharge, 0);
      v_fee numeric := 0;
      v_fee_pct numeric; v_fee_fix numeric; v_fee_iva boolean;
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
      if v_surcharge < 0 then raise exception 'Recargo no válido'; end if;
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
      v_total := v_gross - v_discount + round(v_surcharge, 2);
      if v_total <= 0 then raise exception 'El total debe ser mayor a cero'; end if;
      for v_pay in select * from jsonb_array_elements(p_payments) loop
        v_amt := (v_pay->>'amount')::numeric;
        if v_amt is null or v_amt <= 0 or v_amt > 100000000 then raise exception 'Importe de pago no válido'; end if;
        if not exists (select 1 from public.payment_methods m where m.id = (v_pay->>'method_id')::uuid and m.business_id = v_biz and m.is_active) then raise exception 'Método no válido'; end if;
        -- Comisión del método (Clip/Stori): se calcula sobre lo que se cobró
        -- en ese renglón, ya con el recargo incluido si lo hubo.
        select m.fee_percent, m.fee_fixed, m.fee_iva into v_fee_pct, v_fee_fix, v_fee_iva from public.payment_methods m where m.id = (v_pay->>'method_id')::uuid;
        if v_fee_pct is not null then
          v_fee := v_fee + round((round(v_amt, 2) * v_fee_pct / 100 + coalesce(v_fee_fix, 0)) * (case when v_fee_iva is false then 1 else 1.16 end), 2);
        end if;
        v_paid := v_paid + round(v_amt, 2);
      end loop;
      if v_paid > v_total then raise exception 'El pago excede el total'; end if;
      v_credit := v_total - v_paid;
      if p_customer is not null or v_credit > 0 then
        if p_customer is null or not exists (select 1 from public.customers c where c.id = p_customer and c.branch_id = p_branch and c.is_active) then raise exception 'Cliente no válido para esta venta'; end if;
      end if;
      insert into public.branch_counters (branch_id, last_ticket) values (p_branch, 1) on conflict (branch_id) do update set last_ticket = public.branch_counters.last_ticket + 1 returning last_ticket into v_ticket;
      insert into public.sales (business_id, branch_id, session_id, cashier_id, customer_id, ticket_no, kind, subtotal, discount, total, paid_amount, credit_amount, note, idempotency_key, received_amount, change_amount, surcharge_amount, fee_amount) values (v_biz, p_branch, p_session, v_uid, p_customer, v_ticket, case when v_quick = v_cnt then 'quick' else 'normal' end, v_gross, v_discount, v_total, v_paid, v_credit, coalesce(p_note, ''), p_key, case when p_received is null then null else round(p_received, 2) end, case when p_change is null then null else round(p_change, 2) end, round(v_surcharge, 2), round(v_fee, 2)) returning id into v_sale;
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
      perform private.audit('sale', 'sales', v_sale, v_biz, p_branch, jsonb_build_object('ticket', v_ticket, 'total', v_total, 'paid', v_paid, 'credit', v_credit, 'customer_id', p_customer, 'session_id', p_session, 'received', p_received, 'change', p_change, 'surcharge', round(v_surcharge, 2), 'fee', round(v_fee, 2)));
      return v_sale;
    end;
    $_$;


--
-- Name: delete_category(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_category(p_business uuid, p_category uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                                   declare
                                                                                     v_name text;
                                                                                     begin
                                                                                       if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                         select name into v_name from public.categories where id = p_category and business_id = p_business;
                                                                                           if v_name is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                             if exists (select 1 from public.products where category_id = p_category and business_id = p_business) then
                                                                                                 raise exception 'Esta categoría todavía tiene productos. Muévelos a otra categoría o elimínalos primero.';
                                                                                                   end if;
                                                                                                     delete from public.categories where id = p_category and business_id = p_business;
                                                                                                       perform private.audit('delete_category', 'categories', p_category, p_business, null,
                                                                                                           jsonb_build_object('name', v_name));
                                                                                                           end;
                                                                                                           $$;


--
-- Name: delete_coupon(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_coupon(p_business uuid, p_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare c public.coupons%rowtype; v_used boolean;
begin
  if (select auth.uid()) is null or not private.is_owner()
     or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  select * into c from public.coupons
    where id = p_id and business_id = p_business for update;
  if not found then raise exception 'Ese cupón ya no existe'; end if;
  v_used := c.used_count > 0 or exists (
    select 1 from public.online_orders
    where business_id = p_business and coupon_code = c.code);
  if v_used then
    update public.coupons set is_active = false where id = c.id;
    return jsonb_build_object('deleted', false, 'deactivated', true);
  end if;
  delete from public.coupons where id = c.id;
  return jsonb_build_object('deleted', true, 'deactivated', false);
end;
$$;


--
-- Name: delete_customer(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_customer(p_business uuid, p_customer uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                                                                                                                                                                                                                                                                                                                          declare
                                                                                                                                                                                                                                                                                                                                                                            v_uid uuid := (select auth.uid()); v_name text; v_branch uuid;
                                                                                                                                                                                                                                                                                                                                                                            begin
                                                                                                                                                                                                                                                                                                                                                                              if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                                                select name, branch_id into v_name, v_branch from public.customers where id = p_customer;
                                                                                                                                                                                                                                                                                                                                                                                  if v_name is null then raise exception 'Cliente no encontrado'; end if;
                                                                                                                                                                                                                                                                                                                                                                                    if not exists (select 1 from public.branches where id = v_branch and business_id = p_business) then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                                                      if exists (select 1 from public.sales where customer_id = p_customer) or exists (select 1 from public.credits where customer_id = p_customer) then raise exception 'El cliente tiene ventas o créditos y solo se puede desactivar'; end if;
                                                                                                                                                                                                                                                                                                                                                                                        delete from public.customers where id = p_customer;
                                                                                                                                                                                                                                                                                                                                                                                          perform private.audit('delete', 'customers', p_customer, p_business, v_branch, jsonb_build_object('name', v_name));
                                                                                                                                                                                                                                                                                                                                                                                          end;
                                                                                                                                                                                                                                                                                                                                                                                          $$;


--
-- Name: delete_delivery_zone(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_delivery_zone(p_business uuid, p_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_used boolean;
begin
  if (select auth.uid()) is null or not private.is_owner()
     or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  select exists (select 1 from public.online_orders where delivery_zone_id = p_id)
    into v_used;
  if v_used then
    update public.delivery_zones set is_active = false
      where id = p_id and business_id = p_business;
    if not found then raise exception 'Esa zona ya no existe'; end if;
    return jsonb_build_object('deleted', false, 'deactivated', true);
  end if;
  delete from public.delivery_zones where id = p_id and business_id = p_business;
  if not found then raise exception 'Esa zona ya no existe'; end if;
  return jsonb_build_object('deleted', true, 'deactivated', false);
end;
$$;


--
-- Name: delete_expense(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_expense(p_expense uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                      declare
                                                                        v_uid uuid := (select auth.uid());
                                                                          e public.expenses%rowtype;
                                                                          begin
                                                                            if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                              select * into e from public.expenses where id = p_expense for update;
                                                                                if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                  delete from public.expenses where id = p_expense;
                                                                                    if e.cash_movement_id is not null then
                                                                                        delete from public.cash_movements where id = e.cash_movement_id;
                                                                                          end if;
                                                                                            perform private.audit('delete_expense', 'expenses', p_expense, e.business_id, e.branch_id, jsonb_build_object('concept', e.concept, 'amount', e.amount, 'date', e.expense_date));
                                                                                            end;
                                                                                            $$;


--
-- Name: delete_product(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_product(p_business uuid, p_product uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
  if exists (select 1 from public.inventory_transfers where variant_id = any(v_ids) and business_id = p_business) then
    raise exception 'Este producto ya tiene traspasos registrados y no se puede eliminar. Desactívalo para que ya no se venda.';
  end if;
  -- Migración 0021: los movimientos de inventario ya no bloquean la eliminación.
  -- Solo los bloquean las ventas, los cambios, las compras y los traspasos.
  -- Los movimientos (alta inicial, ajustes de stock) se borran con el producto.
  delete from public.variant_costs where variant_id = any(v_ids) and business_id = p_business;
  delete from public.stock_levels where variant_id = any(v_ids) and business_id = p_business;
  delete from public.inventory_movements where variant_id = any(v_ids) and business_id = p_business;
  delete from public.product_variants where product_id = p_product and business_id = p_business;
  delete from public.products where id = p_product and business_id = p_business;
  perform private.audit('delete_product', 'products', p_product, p_business, null,
    jsonb_build_object('name', v_name, 'variants', coalesce(array_length(v_ids, 1), 0)));
end;
$$;


--
-- Name: delete_supplier(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_supplier(p_business uuid, p_supplier uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                                                                                                                                                                                                                                                                                                                                              declare
                                                                                                                                                                                                                                                                                                                                                                                                v_uid uuid := (select auth.uid()); v_name text;
                                                                                                                                                                                                                                                                                                                                                                                                begin
                                                                                                                                                                                                                                                                                                                                                                                                  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                    select name into v_name from public.suppliers where id = p_supplier and business_id = p_business;
                                                                                                                                                                                                                                                                                                                                                                                                      if v_name is null then raise exception 'Proveedor no encontrado'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                        if exists (select 1 from public.purchases where supplier_id = p_supplier) then raise exception 'El proveedor tiene compras registradas y solo se puede desactivar'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                          delete from public.suppliers where id = p_supplier;
                                                                                                                                                                                                                                                                                                                                                                                                            perform private.audit('delete', 'suppliers', p_supplier, p_business, null, jsonb_build_object('name', v_name));
                                                                                                                                                                                                                                                                                                                                                                                                            end;
                                                                                                                                                                                                                                                                                                                                                                                                            $$;


--
-- Name: delete_variant(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_variant(p_business uuid, p_variant uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
            declare
              v_uid uuid := (select auth.uid()); v_sku text;
              begin
                if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                  select sku into v_sku from public.product_variants where id = p_variant and business_id = p_business;
                    if not found then raise exception 'Variante no encontrada'; end if;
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


--
-- Name: enroll_device(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enroll_device(p_label text DEFAULT ''::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              declare v_uid uuid := (select auth.uid()); v_secret text; v_id uuid;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              begin
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                if v_uid is null or not private.has_password_session() or not exists (select 1 from public.profiles p where p.id = v_uid and p.is_active and not p.is_owner) or not exists (select 1 from public.employee_pins e where e.user_id = v_uid) then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  if (select count(*) from public.employee_devices d where d.user_id = v_uid and d.revoked_at is null) >= 5 then raise exception 'Ya hay demasiados dispositivos vinculados. Pide al dueño que revoque alguno.'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    v_secret := encode(extensions.gen_random_bytes(32), 'hex');
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      insert into public.employee_devices (user_id, secret_hash, label) values (v_uid, encode(extensions.digest(v_secret, 'sha256'), 'hex'), left(coalesce(p_label, ''), 60)) returning id into v_id;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        perform private.audit('enroll_device', 'employee_devices', v_id, null, null, jsonb_build_object('label', left(coalesce(p_label, ''), 60)));
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          return jsonb_build_object('device_id', v_id, 'secret', v_secret);
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          end;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          $$;


--
-- Name: exchange_sale_date(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.exchange_sale_date(p_branch uuid, p_ticket integer) RETURNS timestamp with time zone
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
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


--
-- Name: finance_claim_household_invite(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finance_claim_household_invite(p_member_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
                                                                                                  declare
                                                                                                    v_email text := auth.jwt() ->> 'email';
                                                                                                    begin
                                                                                                      update public.finance_household_members
                                                                                                        set user_id = auth.uid(), status = 'activo'
                                                                                                          where id = p_member_id
                                                                                                              and status = 'pendiente'
                                                                                                                  and lower(invited_email) = lower(v_email);
                                                                                                                    return found;
                                                                                                                    end;
                                                                                                                    $$;


--
-- Name: finance_is_household_member(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finance_is_household_member(p_household_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    AS $$
  select exists (
      select 1 from public.finance_household_members m
          where m.household_id = p_household_id
                and m.user_id = auth.uid()
                      and m.status = 'activo'
                        );
                        $$;


--
-- Name: finance_shares_household(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finance_shares_household(p_owner_id uuid, p_min_role text DEFAULT 'ver'::text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    AS $$
                          select p_owner_id = auth.uid()
                              or exists (
                                    select 1
                                          from public.finance_household_members m1
                                                join public.finance_household_members m2
                                                        on m1.household_id = m2.household_id
                                                              where m1.user_id = auth.uid()
                                                                      and m1.status = 'activo'
                                                                              and (p_min_role = 'ver' or m1.role = 'editar')
                                                                                      and m2.user_id = p_owner_id
                                                                                              and m2.status = 'activo'
                                                                                                  );
                                                                                                  $$;


--
-- Name: get_order_status(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_order_status(p_folio text, p_phone text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_folio text := upper(trim(coalesce(p_folio, '')));
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_result jsonb;
begin
  perform public.release_expired_online_orders();
  if length(v_phone) = 12 and v_phone like '52%' then
    v_phone := substr(v_phone, 3);
  end if;
  if v_folio = '' or v_phone !~ '^[0-9]{10}$' then
    return null;
  end if;
  select jsonb_build_object(
    'business_name', b.name,
    'business_slug', b.slug,
    'folio', o.folio,
    'status', o.status,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_name', i.product_name, 'variant_label', i.variant_label,
        'qty', i.qty, 'unit_price', i.unit_price, 'is_preorder', i.is_preorder)
        order by i.product_name, i.variant_label)
      from (
        select product_name, variant_label, sum(qty) as qty, unit_price, is_preorder
        from public.online_order_items
        where order_id = o.id
        group by product_name, variant_label, unit_price, is_preorder
      ) i
    ), '[]'::jsonb),
    'has_preorder', exists (
      select 1 from public.online_order_items pi
      where pi.order_id = o.id and pi.is_preorder),
    'subtotal', o.subtotal,
    'coupon_code', o.coupon_code,
    'discount', o.discount,
    'delivery_fee', o.delivery_fee,
    'total', o.total,
    'paid', coalesce(p.paid, 0),
    'balance', o.total - coalesce(p.paid, 0),
    'delivery_method', o.delivery_method,
    'delivery_zone_name', coalesce(z.name, ''),
    'carrier', o.carrier,
    'tracking_number', o.tracking_number,
    'expires_at', case when coalesce(p.paid, 0) > 0 then null else o.expires_at end,
    'created_at', o.created_at
  ) into v_result
  from public.online_orders o
  join public.businesses b on b.id = o.business_id
  left join public.delivery_zones z on z.id = o.delivery_zone_id
  left join (
    select order_id, sum(amount) as paid
    from public.online_order_payments
    group by order_id
  ) p on p.order_id = o.id
  where upper(o.folio) = v_folio and o.customer_phone = v_phone;
  return v_result;
end;
$_$;


--
-- Name: get_public_catalog(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_public_catalog(p_slug text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_result jsonb;
begin
  perform public.release_expired_online_orders();
  with biz as (
    select b.id, b.name, b.slug
    from public.businesses b
    where b.slug = lower(trim(coalesce(p_slug, ''))) and b.is_active
  ),
  vars as (
    select v.id, v.product_id, v.size, v.color, p.sale_mode,
           coalesce(p.online_price, v.sale_price) as price,
           coalesce(sum(s.quantity), 0)::integer as stock
    from biz b
    join public.products p
      on p.business_id = b.id and p.online_published and p.is_active
    join public.product_variants v
      on v.product_id = p.id and v.business_id = b.id and v.is_active
    left join public.stock_levels s on s.variant_id = v.id
    group by v.id, v.product_id, v.size, v.color, p.sale_mode, p.online_price, v.sale_price
    -- Preventa se muestra aunque no haya existencia; normal exige stock.
    having p.sale_mode = 'preventa' or coalesce(sum(s.quantity), 0) > 0
  ),
  prods as (
    select p.id, p.name, p.brand, p.description, p.compatible_models,
           p.image_url, p.online_featured, c.name as category,
           p.sale_mode, p.preorder_goal, p.preorder_closes_at,
           coalesce(res.reserved, 0) as preorder_reserved,
           (p.preorder_goal is not null
             and coalesce(res.reserved, 0) >= p.preorder_goal) as preorder_goal_reached,
           (p.preorder_closes_at is not null
             and p.preorder_closes_at <= now()) as preorder_closed,
           min(v.price) as price,
           jsonb_agg(
             jsonb_build_object(
               'id', v.id, 'size', v.size, 'color', v.color, 'price', v.price,
               'availability', case when v.sale_mode = 'preventa' then 'preventa'
                                    when v.stock <= 3 then 'low' else 'ok' end,
               'max_qty', case when v.sale_mode = 'preventa' then 99 else v.stock end
             ) order by v.size, v.color
           ) as variants
    from biz b
    join public.products p
      on p.business_id = b.id and p.online_published and p.is_active
    join vars v on v.product_id = p.id
    left join public.categories c on c.id = p.category_id and c.is_active
    -- Apartados que cuentan para la meta: pedidos no cancelados (los
    -- vencidos sin anticipo ya se cancelaron arriba al liberar).
    left join lateral (
      select sum(i.qty)::integer as reserved
      from public.online_order_items i
      join public.online_orders o on o.id = i.order_id and o.status <> 'cancelado'
      join public.product_variants pv on pv.id = i.variant_id
      where pv.product_id = p.id and i.is_preorder
    ) res on true
    group by p.id, c.name, res.reserved
  )
  select case
    when not exists (select 1 from biz) then null
    else jsonb_build_object(
      'business', (select jsonb_build_object('name', name, 'slug', slug) from biz),
      'categories', coalesce((
        select jsonb_agg(cat order by cat)
        from (select distinct category as cat from prods where category is not null) x
      ), '[]'::jsonb),
      'delivery_zones', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', z.id, 'name', z.name, 'method', z.method,
          'fee', z.fee, 'sort_order', z.sort_order)
          order by z.sort_order, z.name)
        from public.delivery_zones z
        where z.business_id = (select id from biz) and z.is_active
      ), '[]'::jsonb),
      'payment_info', coalesce((
        select jsonb_strip_nulls(jsonb_build_object(
          'bank_name', nullif(trim(pi.bank_name), ''),
          'account_holder', nullif(trim(pi.account_holder), ''),
          'clabe', nullif(trim(pi.clabe), ''),
          'card_number', nullif(trim(pi.card_number), ''),
          'payment_link', nullif(trim(pi.payment_link), ''),
          'instructions', nullif(trim(pi.instructions), '')))
        from public.business_payment_info pi
        where pi.business_id = (select id from biz)
      ), '{}'::jsonb),
      'free_shipping_from', (
        select pi.free_shipping_from from public.business_payment_info pi
        where pi.business_id = (select id from biz)
      ),
      'products', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', id, 'name', name, 'brand', brand, 'description', description,
            'compatible_models', compatible_models, 'category', category,
            'image_url', image_url, 'online_featured', online_featured,
            'sale_mode', sale_mode, 'preorder_goal', preorder_goal,
            'preorder_reserved', preorder_reserved,
            'preorder_closes_at', preorder_closes_at,
            'preorder_goal_reached', preorder_goal_reached,
            'preorder_closed', preorder_closed,
            'price', price, 'variants', variants
          ) order by online_featured desc, name
        ) from prods
      ), '[]'::jsonb)
    )
  end into v_result;
  return v_result;
end;
$$;


--
-- Name: list_employee_devices(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_employee_devices(p_user uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'label', d.label, 'created_at', d.created_at,
                    'last_used_at', d.last_used_at, 'revoked_at', d.revoked_at) order by d.created_at desc)
                   from public.employee_devices d where d.user_id = p_user), '[]'::jsonb);
end;
$$;


--
-- Name: list_online_customers(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_online_customers(p_business uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  perform public.release_expired_online_orders();
  select coalesce(jsonb_agg(row_data order by last_order_at desc), '[]'::jsonb)
    into v_result
  from (
    select max(o.created_at) as last_order_at, jsonb_build_object(
      'customer_name', (array_agg(o.customer_name order by o.created_at desc))[1],
      'customer_phone', o.customer_phone,
      'orders_count', count(*) filter (where o.status <> 'cancelado'),
      'delivered_count', count(*) filter (where o.status = 'entregado'),
      'total_spent', coalesce(sum(o.total) filter (where o.status = 'entregado'), 0),
      'pending_balance', coalesce(sum(greatest(o.total - coalesce(pay.paid, 0), 0))
        filter (where o.status not in ('cancelado')), 0),
      'last_order_at', max(o.created_at),
      'last_folio', (array_agg(o.folio order by o.created_at desc))[1]
    ) as row_data
    from public.online_orders o
    left join lateral (
      select sum(amount) as paid from public.online_order_payments
      where order_id = o.id
    ) pay on true
    where o.business_id = p_business
    group by o.customer_phone
  ) x;
  return v_result;
end;
$$;


--
-- Name: list_online_orders(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_online_orders(p_business uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  perform public.release_expired_online_orders();
  select coalesce(jsonb_agg(row_data order by created_at desc), '[]'::jsonb)
    into v_result
  from (
    select o.created_at, jsonb_build_object(
      'id', o.id, 'folio', o.folio, 'customer_name', o.customer_name,
      'customer_phone', o.customer_phone, 'status', o.status,
      'subtotal', o.subtotal, 'coupon_code', o.coupon_code,
      'discount', o.discount,
      'delivery_method', o.delivery_method,
      'delivery_zone_id', o.delivery_zone_id,
      'delivery_zone_name', coalesce(z.name, ''),
      'delivery_fee', o.delivery_fee,
      'delivery_address', o.delivery_address,
      'delivery_reference', o.delivery_reference,
      'carrier', o.carrier, 'tracking_number', o.tracking_number,
      'customer_orders_count', coalesce(hist.cnt, 0),
      'customer_total_spent', coalesce(hist.spent, 0),
      'has_preorder', exists (
        select 1 from public.online_order_items pi
        where pi.order_id = o.id and pi.is_preorder),
      'total', o.total, 'paid', coalesce(pay.paid, 0),
      'balance', o.total - coalesce(pay.paid, 0),
      'expires_at', o.expires_at, 'sale_id', o.sale_id, 'notes', o.notes,
      'created_at', o.created_at,
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_name', g.product_name, 'variant_label', g.variant_label,
          'qty', g.qty, 'unit_price', g.unit_price, 'is_preorder', g.is_preorder)
          order by g.product_name, g.variant_label)
        from (
          select i.product_name, i.variant_label, sum(i.qty) as qty, i.unit_price,
                 i.is_preorder
          from public.online_order_items i where i.order_id = o.id
          group by i.product_name, i.variant_label, i.unit_price, i.is_preorder
        ) g
      ), '[]'::jsonb),
      'payments', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', p.id, 'amount', p.amount, 'method', p.method,
          'note', p.note, 'created_at', p.created_at) order by p.created_at)
        from public.online_order_payments p where p.order_id = o.id
      ), '[]'::jsonb)
    ) as row_data
    from public.online_orders o
    left join public.delivery_zones z on z.id = o.delivery_zone_id
    left join lateral (
      select count(*) filter (where h.status <> 'cancelado') as cnt,
             coalesce(sum(h.total) filter (where h.status = 'entregado'), 0) as spent
      from public.online_orders h
      where h.business_id = o.business_id and h.customer_phone = o.customer_phone
    ) hist on true
    left join lateral (
      select sum(amount) as paid from public.online_order_payments
      where order_id = o.id
    ) pay on true
    where o.business_id = p_business
  ) x;
  return v_result;
end;
$$;


--
-- Name: list_preorder_summary(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_preorder_summary(p_business uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  perform public.release_expired_online_orders();
  select coalesce(jsonb_agg(row_data order by closes_at nulls last, product_name),
                  '[]'::jsonb)
    into v_result
  from (
    select p.preorder_closes_at as closes_at, p.name as product_name,
      jsonb_build_object(
        'product_id', p.id,
        'product_name', p.name,
        'image_url', p.image_url,
        'published', p.online_published,
        'goal', p.preorder_goal,
        'reserved', coalesce(res.reserved, 0),
        'closes_at', p.preorder_closes_at,
        'goal_reached', p.preorder_goal is not null
          and coalesce(res.reserved, 0) >= p.preorder_goal,
        'closed', p.preorder_closes_at is not null
          and p.preorder_closes_at <= now(),
        'refunds', case
          when p.preorder_closes_at is not null
               and p.preorder_closes_at <= now()
               and (p.preorder_goal is null
                    or coalesce(res.reserved, 0) < p.preorder_goal)
          then coalesce((
            select jsonb_agg(jsonb_build_object(
              'order_id', r.id, 'folio', r.folio,
              'customer_name', r.customer_name,
              'customer_phone', r.customer_phone,
              'paid', r.paid, 'total', r.total) order by r.created_at)
            from (
              select o.id, o.folio, o.customer_name, o.customer_phone,
                     o.total, o.created_at,
                     coalesce(sum(pay.amount), 0) as paid
              from public.online_orders o
              left join public.online_order_payments pay on pay.order_id = o.id
              where o.business_id = p_business
                and o.status in ('nuevo','apartado','pagado','enviado')
                and exists (
                  select 1 from public.online_order_items i
                  join public.product_variants pv on pv.id = i.variant_id
                  where i.order_id = o.id and i.is_preorder
                    and pv.product_id = p.id)
              group by o.id, o.folio, o.customer_name, o.customer_phone,
                       o.total, o.created_at
              having coalesce(sum(pay.amount), 0) > 0
            ) r
          ), '[]'::jsonb)
          else '[]'::jsonb
        end
      ) as row_data
    from public.products p
    left join lateral (
      select sum(i.qty)::integer as reserved
      from public.online_order_items i
      join public.online_orders o on o.id = i.order_id and o.status <> 'cancelado'
      join public.product_variants pv on pv.id = i.variant_id
      where pv.product_id = p.id and i.is_preorder
    ) res on true
    where p.business_id = p_business
      and p.sale_mode = 'preventa' and p.is_active
  ) x;
  return v_result;
end;
$$;


--
-- Name: my_pin_status(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.my_pin_status() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select coalesce((select jsonb_build_object('has_pin', true, 'disabled', p.disabled, 'locked_until', p.locked_until)
                   from public.employee_pins p where p.user_id = (select auth.uid())),
                  jsonb_build_object('has_pin', false, 'disabled', false, 'locked_until', null));
$$;


--
-- Name: open_cash_session(uuid, numeric, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.open_cash_session(p_branch uuid, p_opening numeric, p_key uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                                                                                                                                                                                                                                    declare v_uid uuid := (select auth.uid()); v_biz uuid; v_id uuid;
                                                                                                                                                                                                                                                                                    begin
                                                                                                                                                                                                                                                                                      if v_uid is null or not private.has_branch_access(p_branch) then
                                                                                                                                                                                                                                                                                          raise exception 'Operación no permitida' using errcode = '42501';
                                                                                                                                                                                                                                                                                            end if;
                                                                                                                                                                                                                                                                                              if p_opening is null or p_opening < 0 or p_opening > 100000000 then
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
                                                                                                                                                                                                                                                                                                                              insert into public.cash_sessions (business_id, branch_id, cashier_id, opening_amount, idempotency_key) values (v_biz, p_branch, v_uid, round(p_opening, 2), p_key) returning id into v_id;
                                                                                                                                                                                                                                                                                                                                exception when unique_violation then
                                                                                                                                                                                                                                                                                                                                    raise exception 'Ya tienes una caja abierta en esta sucursal';
                                                                                                                                                                                                                                                                                                                                      end;
                                                                                                                                                                                                                                                                                                                                        perform private.audit('open_cash_session', 'cash_sessions', v_id, v_biz, p_branch, jsonb_build_object('opening', round(p_opening, 2)));
                                                                                                                                                                                                                                                                                                                                          return v_id;
                                                                                                                                                                                                                                                                                                                                          end;
                                                                                                                                                                                                                                                                                                                                          $$;


--
-- Name: owner_pin_status(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.owner_pin_status() RETURNS TABLE(user_id uuid, locked_until timestamp with time zone, failed_attempts integer, disabled boolean, updated_at timestamp with time zone)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  return query select e.user_id, e.locked_until, e.failed_attempts, e.disabled, e.updated_at from public.employee_pins e;
end;
$$;


--
-- Name: owner_report(timestamp with time zone, timestamp with time zone, uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.owner_report(p_from timestamp with time zone, p_to timestamp with time zone, p_business uuid DEFAULT NULL::uuid, p_branch uuid DEFAULT NULL::uuid, p_tz text DEFAULT 'UTC'::text) RETURNS jsonb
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


--
-- Name: owner_set_pin(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.owner_set_pin(p_user uuid, p_pin text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not private.is_owner() or not exists (
       select 1 from public.profiles p where p.id = p_user and p.is_active and not p.is_owner) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if not private.valid_pin(p_pin) then
    raise exception 'El PIN debe tener de 4 a 6 dígitos y no ser una secuencia o repetición obvia';
  end if;
  perform private.store_pin(p_user, p_pin, (select auth.uid()));
  perform private.audit('set_pin', 'employee_pins', p_user, null, null, jsonb_build_object('by', 'owner'));
end;
$$;


--
-- Name: pin_login_check(uuid, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.pin_login_check(p_device uuid, p_secret text, p_pin text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare d public.employee_devices%rowtype; pr public.employee_pins%rowtype; pf public.profiles%rowtype; v_fail integer;
begin
  if p_device is null or p_pin is null or p_pin !~ '^[0-9]{4,6}$' or p_secret is null or length(p_secret) > 200 then
    return jsonb_build_object('status', 'invalid');
  end if;
  select * into d from public.employee_devices where id = p_device and revoked_at is null;
  if not found or d.secret_hash <> encode(extensions.digest(p_secret, 'sha256'), 'hex') then
    return jsonb_build_object('status', 'invalid');
  end if;
  select * into pf from public.profiles where id = d.user_id;
  if not found or not pf.is_active or pf.is_owner then return jsonb_build_object('status', 'invalid'); end if;
  select * into pr from public.employee_pins where user_id = d.user_id for update;
  if not found then return jsonb_build_object('status', 'invalid'); end if;
  if pr.disabled then return jsonb_build_object('status', 'disabled'); end if;
  if pr.locked_until is not null and pr.locked_until > now() then
    return jsonb_build_object('status', 'locked', 'retry_after', ceil(extract(epoch from (pr.locked_until - now())))::integer);
  end if;
  if pr.pin_hash = extensions.crypt(p_pin, pr.pin_hash) then
    update public.employee_pins set failed_attempts = 0, locked_until = null where user_id = d.user_id;
    update public.employee_devices set last_used_at = now() where id = d.id;
    return jsonb_build_object('status', 'ok', 'user_id', d.user_id);
  end if;
  v_fail := pr.failed_attempts + 1;
  update public.employee_pins
    set failed_attempts = v_fail,
        locked_until = case when v_fail < 10 and v_fail % 5 = 0 then now() + interval '15 minutes' else locked_until end,
        disabled = (v_fail >= 10)
    where user_id = d.user_id;
  if v_fail % 5 = 0 then
    perform private.audit(case when v_fail >= 10 then 'pin_disabled' else 'pin_locked' end, 'employee_pins', d.user_id, null, null,
                          jsonb_build_object('failed_attempts', v_fail));
  end if;
  if v_fail >= 10 then return jsonb_build_object('status', 'disabled'); end if;
  if v_fail % 5 = 0 then return jsonb_build_object('status', 'locked', 'retry_after', 900); end if;
  return jsonb_build_object('status', 'wrong', 'attempts_left', 5 - (v_fail % 5));
end;
$_$;


--
-- Name: quiniela_block_late_pick(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.quiniela_block_late_pick() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
                                                                      begin
                                                                        if exists (
                                                                            select 1 from public.quiniela_matches m
                                                                                where m.id = new.match_id and m.kickoff_at <= now()
                                                                                  ) then
                                                                                      raise exception 'No se pueden registrar pronósticos después del inicio del partido';
                                                                                        end if;
                                                                                          return new;
                                                                                          end;
                                                                                          $$;


--
-- Name: quiniela_participants_block_name_after_submit(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.quiniela_participants_block_name_after_submit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
                           begin
                             if old.submitted_at is not null
                                  and (new.name is distinct from old.name
                                            or new.phone is distinct from old.phone) then
                                                raise exception 'esta quiniela ya fue enviada: ya no se puede cambiar el nombre';
                                                  end if;
                                                    return new;
                                                    end;
                                                    $$;


--
-- Name: quiniela_picks_block_after_submit(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.quiniela_picks_block_after_submit() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
  declare
    v_submitted_at timestamptz;
    begin
      select submitted_at into v_submitted_at
          from public.quiniela_participants
             where id = new.participant_id;
               if v_submitted_at is not null then
                   raise exception 'esta quiniela ya fue enviada y no se puede modificar';
                     end if;
                       return new;
                       end;
                       $$;


--
-- Name: quiniela_picks_check_kickoff(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.quiniela_picks_check_kickoff() RETURNS trigger
    LANGUAGE plpgsql
    AS $$ declare v_kickoff timestamptz; begin select kickoff into v_kickoff from public.quiniela_matches where id = new.match_id; if v_kickoff is null then raise exception 'partido no encontrado'; end if; if v_kickoff <= now() then raise exception 'este partido ya empezó: ya no se puede pronosticar'; end if; return new; end; $$;


--
-- Name: record_cash_movement(uuid, text, numeric, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.record_cash_movement(p_session uuid, p_type text, p_amount numeric, p_note text DEFAULT ''::text, p_key uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                                                                                                                                                                                                                                                                                                                                                  declare v_uid uuid := (select auth.uid()); s public.cash_sessions%rowtype; v_id uuid;
                                                                                                                                                                                                                                                                                                                                                                                                  begin
                                                                                                                                                                                                                                                                                                                                                                                                    if v_uid is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                      if p_type not in ('income', 'expense', 'withdrawal') then raise exception 'Tipo de movimiento no válido'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                        if p_amount is null or p_amount <= 0 or p_amount > 100000000 then raise exception 'Importe no válido'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                          if p_key is not null then
                                                                                                                                                                                                                                                                                                                                                                                                              perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
                                                                                                                                                                                                                                                                                                                                                                                                                  select id into v_id from public.cash_movements where created_by = v_uid and idempotency_key = p_key;
                                                                                                                                                                                                                                                                                                                                                                                                                      if found then return v_id; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                        end if;
                                                                                                                                                                                                                                                                                                                                                                                                                          select * into s from public.cash_sessions where id = p_session for update;
                                                                                                                                                                                                                                                                                                                                                                                                                            if not found or s.status <> 'open' or not private.has_branch_access(s.branch_id) or (s.cashier_id <> v_uid and not private.is_owner()) then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                              insert into public.cash_movements (business_id, branch_id, session_id, movement_type, amount, note, idempotency_key, created_by) values (s.business_id, s.branch_id, s.id, p_type, round(p_amount, 2), coalesce(p_note, ''), p_key, v_uid) returning id into v_id;
                                                                                                                                                                                                                                                                                                                                                                                                                                if p_type = 'expense' then
                                                                                                                                                                                                                                                                                                                                                                                                                                    insert into public.expenses (business_id, branch_id, concept, amount, expense_date, session_id, cash_movement_id, created_by) values (s.business_id, s.branch_id, left(coalesce(nullif(trim(p_note), ''), 'Gasto de caja'), 200), round(p_amount, 2), (now() at time zone 'America/Mexico_City')::date, s.id, v_id, v_uid);
                                                                                                                                                                                                                                                                                                                                                                                                                                      end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                        perform private.audit('cash_movement', 'cash_movements', v_id, s.business_id, s.branch_id, jsonb_build_object('type', p_type, 'amount', round(p_amount, 2), 'note', coalesce(p_note, ''), 'session_id', p_session));
                                                                                                                                                                                                                                                                                                                                                                                                                                          return v_id;
                                                                                                                                                                                                                                                                                                                                                                                                                                          end;
                                                                                                                                                                                                                                                                                                                                                                                                                                          $$;


--
-- Name: register_credit_payment(uuid, numeric, uuid, uuid, uuid, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.register_credit_payment(p_credit uuid, p_amount numeric, p_method uuid, p_session uuid, p_key uuid DEFAULT NULL::uuid, p_surcharge numeric DEFAULT 0) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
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
                                                                                                                        if not exists (select 1 from public.customers cu where cu.id = c.customer_id and cu.is_active) then raise exception 'El cliente está desactivado: no se pueden registrar abonos en sus créditos'; end if;
                                                                                                                          select * into s from public.cash_sessions where id = p_session for update;
                                                                                                                            if not found or s.branch_id <> c.branch_id or s.cashier_id <> v_uid or s.status <> 'open' then raise exception 'Caja no disponible'; end if;
                                                                                                                              select m.fee_percent, m.fee_fixed, m.fee_iva into v_fee_pct, v_fee_fix, v_fee_iva
                                                                                                                                  from public.payment_methods m where m.id = p_method and m.business_id = c.business_id and m.is_active;
                                                                                                                                    if not found then raise exception 'Método de pago no válido'; end if;
                                                                                                                                      v_amt := round(coalesce(p_amount, 0), 2);
                                                                                                                                        if v_amt <= 0 then raise exception 'Importe no válido'; end if;
                                                                                                                                          if v_amt > c.balance then raise exception 'El abono excede el saldo'; end if;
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


--
-- Name: register_expense(uuid, text, numeric, date, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.register_expense(p_branch uuid, p_concept text, p_amount numeric, p_date date DEFAULT NULL::date, p_session uuid DEFAULT NULL::uuid, p_key uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                                                                                                                                                                                                                                                                                          declare
                                                                                                                                                                                                                                                                                                                                            v_uid uuid := (select auth.uid()); v_biz uuid; v_id uuid; v_mv uuid; ss public.cash_sessions%rowtype; v_amt numeric;
                                                                                                                                                                                                                                                                                                                                            begin
                                                                                                                                                                                                                                                                                                                                              if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                select business_id into v_biz from public.branches where id = p_branch and is_active;
                                                                                                                                                                                                                                                                                                                                                  if v_biz is null then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                    v_amt := round(coalesce(p_amount, 0), 2);
                                                                                                                                                                                                                                                                                                                                                      if v_amt <= 0 or v_amt > 100000000 then raise exception 'Importe no válido'; end if;
                                                                                                                                                                                                                                                                                                                                                        if p_concept is null or length(trim(p_concept)) not between 1 and 200 then raise exception 'Concepto no válido'; end if;
                                                                                                                                                                                                                                                                                                                                                          if p_key is not null then
                                                                                                                                                                                                                                                                                                                                                              perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
                                                                                                                                                                                                                                                                                                                                                                  select id into v_id from public.expenses where created_by = v_uid and idempotency_key = p_key;
                                                                                                                                                                                                                                                                                                                                                                      if found then return v_id; end if;
                                                                                                                                                                                                                                                                                                                                                                        end if;
                                                                                                                                                                                                                                                                                                                                                                          if p_session is not null then
                                                                                                                                                                                                                                                                                                                                                                              select * into ss from public.cash_sessions where id = p_session for update;
                                                                                                                                                                                                                                                                                                                                                                                  if not found or ss.branch_id <> p_branch or ss.status <> 'open' then raise exception 'Caja no disponible'; end if;
                                                                                                                                                                                                                                                                                                                                                                                      insert into public.cash_movements (business_id, branch_id, session_id, movement_type, amount, note, created_by) values (v_biz, p_branch, p_session, 'expense', v_amt, trim(p_concept), v_uid) returning id into v_mv;
                                                                                                                                                                                                                                                                                                                                                                                        end if;
                                                                                                                                                                                                                                                                                                                                                                                          insert into public.expenses (business_id, branch_id, concept, amount, expense_date, session_id, cash_movement_id, idempotency_key, created_by) values (v_biz, p_branch, trim(p_concept), v_amt, coalesce(p_date, (now() at time zone 'America/Mexico_City')::date), p_session, v_mv, p_key, v_uid) returning id into v_id;
                                                                                                                                                                                                                                                                                                                                                                                            perform private.audit('expense', 'expenses', v_id, v_biz, p_branch, jsonb_build_object('concept', trim(p_concept), 'amount', v_amt, 'session_id', p_session));
                                                                                                                                                                                                                                                                                                                                                                                              return v_id;
                                                                                                                                                                                                                                                                                                                                                                                              end;
                                                                                                                                                                                                                                                                                                                                                                                              $$;


--
-- Name: register_online_payment(uuid, numeric, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.register_online_payment(p_order uuid, p_amount numeric, p_method text, p_note text DEFAULT ''::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare o public.online_orders%rowtype; v_paid numeric; v_status text;
begin
  select * into o from public.online_orders where id = p_order for update;
  if not found or (select auth.uid()) is null
     or not private.has_business_access(o.business_id) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if o.status in ('cancelado','entregado') then
    raise exception 'Este pedido ya está % y no acepta abonos', o.status;
  end if;
  if p_method not in ('transferencia','efectivo','tarjeta') then
    raise exception 'Método de pago no válido';
  end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.online_order_payments where order_id = o.id;
  if p_amount is null or p_amount <= 0 or round(p_amount, 2) > o.total - v_paid then
    raise exception 'El abono no puede pasar del saldo de %', o.total - v_paid;
  end if;
  insert into public.online_order_payments
    (order_id, business_id, amount, method, note, created_by)
  values (o.id, o.business_id, round(p_amount, 2), p_method,
          left(trim(coalesce(p_note, '')), 200), (select auth.uid()));
  v_paid := v_paid + round(p_amount, 2);
  v_status := case
    when o.status = 'enviado' then 'enviado'
    when v_paid >= o.total then 'pagado'
    else 'apartado' end;
  update public.online_orders
    set status = v_status, expires_at = null, updated_at = now()
    where id = o.id;
  perform private.audit('online_payment', 'online_orders', o.id, o.business_id, null,
    jsonb_build_object('folio', o.folio, 'amount', round(p_amount, 2),
                       'method', p_method, 'paid', v_paid));
  return jsonb_build_object('status', v_status, 'paid', v_paid,
                            'balance', o.total - v_paid);
end;
$$;


--
-- Name: release_expired_online_orders(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.release_expired_online_orders() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare o record; it record; v_count integer := 0;
begin
  for o in
    select oo.* from public.online_orders oo
    where oo.status in ('nuevo','apartado')
      and oo.expires_at is not null and oo.expires_at < now()
      and not exists (select 1 from public.online_order_payments p where p.order_id = oo.id)
    for update skip locked
  loop
    for it in select * from public.online_order_items
              where order_id = o.id and not is_preorder loop
      perform private.online_stock_move(it.branch_id, it.variant_id, it.qty,
        'online_release_in', 'Apartado vencido ' || o.folio);
    end loop;
    if o.coupon_code <> '' then
      update public.coupons set used_count = greatest(used_count - 1, 0)
        where business_id = o.business_id and code = o.coupon_code;
    end if;
    update public.online_orders
      set status = 'cancelado', expires_at = null, updated_at = now(),
          notes = left(trim(notes || ' Cancelado solo: venció sin anticipo.'), 300)
      where id = o.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;


--
-- Name: reset_pin_lock(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.reset_pin_lock(p_user uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  update public.employee_pins set failed_attempts = 0, locked_until = null, disabled = false where user_id = p_user;
  perform private.audit('reset_pin_lock', 'employee_pins', p_user, null, null, '{}'::jsonb);
end;
$$;


--
-- Name: return_sale(uuid, jsonb, text, uuid, uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.return_sale(p_sale uuid, p_items jsonb, p_reason text, p_refund_method uuid DEFAULT NULL::uuid, p_session uuid DEFAULT NULL::uuid, p_key uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p_items is null then raise exception 'Artículos no válidos'; end if;
  return private.process_return(p_sale, p_items, 'return', p_reason, p_refund_method, p_session, p_key);
end;
$$;


--
-- Name: revoke_device(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.revoke_device(p_device uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_uid uuid := (select auth.uid()); d public.employee_devices%rowtype;
begin
  select * into d from public.employee_devices where id = p_device;
  if not found or v_uid is null or (d.user_id <> v_uid and not private.is_owner()) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  update public.employee_devices set revoked_at = coalesce(revoked_at, now()) where id = p_device;
end;
$$;


--
-- Name: save_coupon(uuid, uuid, text, text, numeric, numeric, integer, timestamp with time zone, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_coupon(p_business uuid, p_id uuid, p_code text, p_kind text, p_value numeric, p_min_subtotal numeric DEFAULT 0, p_max_uses integer DEFAULT NULL::integer, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_active boolean DEFAULT true) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_code text := upper(trim(coalesce(p_code, '')));
  c public.coupons%rowtype;
begin
  if (select auth.uid()) is null or not private.is_owner()
     or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if v_code !~ '^[A-Z0-9][A-Z0-9_-]{2,23}$' then
    raise exception 'El código del cupón debe tener de 3 a 24 caracteres: letras, números, guion o guion bajo';
  end if;
  if p_kind not in ('percent','fixed') then
    raise exception 'Tipo de cupón no válido';
  end if;
  if p_value is null or p_value <= 0 then
    raise exception 'El descuento del cupón debe ser mayor a cero';
  end if;
  if p_kind = 'percent' and p_value > 100 then
    raise exception 'El porcentaje no puede pasar de 100';
  end if;
  if coalesce(p_min_subtotal, 0) < 0 then
    raise exception 'La compra mínima no es válida';
  end if;
  if p_max_uses is not null and p_max_uses <= 0 then
    raise exception 'Los usos máximos deben ser mayor a cero o quedar vacíos';
  end if;
  if p_id is null then
    insert into public.coupons
      (business_id, code, kind, value, min_subtotal, max_uses, expires_at, is_active)
    values (p_business, v_code, p_kind, round(p_value, 2),
            round(coalesce(p_min_subtotal, 0), 2), p_max_uses, p_expires_at,
            coalesce(p_active, true))
    returning * into c;
  else
    update public.coupons
      set code = v_code, kind = p_kind, value = round(p_value, 2),
          min_subtotal = round(coalesce(p_min_subtotal, 0), 2),
          max_uses = p_max_uses, expires_at = p_expires_at,
          is_active = coalesce(p_active, true)
      where id = p_id and business_id = p_business
      returning * into c;
    if not found then raise exception 'Ese cupón ya no existe'; end if;
  end if;
  perform private.audit('coupon_save', 'coupons', c.id, p_business, null,
    jsonb_build_object('code', c.code, 'kind', c.kind, 'value', c.value,
                       'is_active', c.is_active));
  return jsonb_build_object('id', c.id, 'code', c.code, 'kind', c.kind,
    'value', c.value, 'min_subtotal', c.min_subtotal, 'max_uses', c.max_uses,
    'used_count', c.used_count, 'expires_at', c.expires_at,
    'is_active', c.is_active);
exception when unique_violation then
  raise exception 'Ya hay un cupón con ese código en este negocio';
end;
$_$;


--
-- Name: save_delivery_zone(uuid, uuid, text, text, numeric, boolean, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_delivery_zone(p_business uuid, p_id uuid, p_name text, p_method text, p_fee numeric, p_active boolean, p_sort integer DEFAULT 0) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare z public.delivery_zones%rowtype;
begin
  if (select auth.uid()) is null or not private.is_owner()
     or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_name, ''))) < 2 or length(trim(p_name)) > 80 then
    raise exception 'Escribe el nombre de la zona';
  end if;
  if p_method not in ('punto','domicilio','paqueteria') then
    raise exception 'Tipo de entrega no válido';
  end if;
  if p_fee is null or p_fee < 0 then
    raise exception 'El costo de la zona no es válido';
  end if;
  if p_id is null then
    insert into public.delivery_zones (business_id, name, method, fee, is_active, sort_order)
    values (p_business, trim(p_name), p_method, round(p_fee, 2),
            coalesce(p_active, true), coalesce(p_sort, 0))
    returning * into z;
  else
    update public.delivery_zones
      set name = trim(p_name), method = p_method, fee = round(p_fee, 2),
          is_active = coalesce(p_active, true), sort_order = coalesce(p_sort, 0)
      where id = p_id and business_id = p_business
      returning * into z;
    if not found then raise exception 'Esa zona ya no existe'; end if;
  end if;
  perform private.audit('delivery_zone_save', 'delivery_zones', z.id, p_business, null,
    jsonb_build_object('name', z.name, 'method', z.method, 'fee', z.fee,
                       'is_active', z.is_active));
  return jsonb_build_object('id', z.id, 'name', z.name, 'method', z.method,
                            'fee', z.fee, 'is_active', z.is_active,
                            'sort_order', z.sort_order);
exception when unique_violation then
  raise exception 'Ya hay una zona con ese nombre en este negocio';
end;
$$;


--
-- Name: save_payment_info(uuid, text, text, text, text, text, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_payment_info(p_business uuid, p_bank_name text DEFAULT ''::text, p_account_holder text DEFAULT ''::text, p_clabe text DEFAULT ''::text, p_card_number text DEFAULT ''::text, p_payment_link text DEFAULT ''::text, p_instructions text DEFAULT ''::text, p_free_shipping_from numeric DEFAULT NULL::numeric) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_clabe text := regexp_replace(coalesce(p_clabe, ''), '[^0-9]', '', 'g');
  v_card text := regexp_replace(coalesce(p_card_number, ''), '[^0-9]', '', 'g');
  v_link text := trim(coalesce(p_payment_link, ''));
  r public.business_payment_info%rowtype;
begin
  if (select auth.uid()) is null or not private.is_owner()
     or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if v_clabe <> '' and v_clabe !~ '^[0-9]{18}$' then
    raise exception 'La CLABE debe tener 18 dígitos';
  end if;
  if v_card <> '' and v_card !~ '^[0-9]{16}$' then
    raise exception 'El número de tarjeta debe tener 16 dígitos';
  end if;
  if p_free_shipping_from is not null and p_free_shipping_from <= 0 then
    raise exception 'El monto de envío gratis debe ser mayor a cero o quedar vacío';
  end if;
  if v_link <> '' and (v_link !~ '^https://[^[:space:]]+$' or length(v_link) > 500) then
    raise exception 'El link de pago debe empezar con https://';
  end if;
  insert into public.business_payment_info
    (business_id, bank_name, account_holder, clabe, card_number,
     payment_link, instructions, free_shipping_from, updated_at)
  values (p_business, left(trim(coalesce(p_bank_name, '')), 80),
          left(trim(coalesce(p_account_holder, '')), 120), v_clabe, v_card,
          v_link, left(trim(coalesce(p_instructions, '')), 500),
          case when p_free_shipping_from is null then null
               else round(p_free_shipping_from, 2) end, now())
  on conflict (business_id) do update
    set bank_name = excluded.bank_name,
        account_holder = excluded.account_holder,
        clabe = excluded.clabe,
        card_number = excluded.card_number,
        payment_link = excluded.payment_link,
        instructions = excluded.instructions,
        free_shipping_from = excluded.free_shipping_from,
        updated_at = now()
  returning * into r;
  -- La auditoría no guarda CLABE ni tarjeta completas, solo qué campos hay.
  perform private.audit('payment_info_save', 'business_payment_info', r.business_id,
    p_business, null,
    jsonb_build_object('bank_name', r.bank_name,
      'has_clabe', r.clabe <> '', 'has_card', r.card_number <> '',
      'has_link', r.payment_link <> '',
      'free_shipping_from', r.free_shipping_from));
  return jsonb_build_object('bank_name', r.bank_name,
    'account_holder', r.account_holder, 'clabe', r.clabe,
    'card_number', r.card_number, 'payment_link', r.payment_link,
    'instructions', r.instructions, 'free_shipping_from', r.free_shipping_from);
end;
$_$;


--
-- Name: set_my_display_name(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_my_display_name(p_name text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
begin
  update public.profiles
       set display_name = nullif(left(trim(coalesce(p_name, '')), 60), '')
          where id = auth.uid();
          end;
          $$;


--
-- Name: set_my_pin(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_my_pin(p_pin text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare v_uid uuid := (select auth.uid());
begin
  if v_uid is null or not private.has_password_session()
     or not exists (select 1 from public.profiles p where p.id = v_uid and p.is_active and not p.is_owner) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if not private.valid_pin(p_pin) then
    raise exception 'El PIN debe tener de 4 a 6 dígitos y no ser una secuencia o repetición obvia';
  end if;
  perform private.store_pin(v_uid, p_pin, v_uid);
  perform private.audit('set_pin', 'employee_pins', v_uid, null, null, jsonb_build_object('by', 'self'));
end;
$$;


--
-- Name: set_online_order_status(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_online_order_status(p_order uuid, p_status text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  o public.online_orders%rowtype; it record; pay record;
  v_paid numeric; v_balance numeric; v_branch uuid; v_customer uuid;
  v_sale uuid; v_ticket integer; v_item_id uuid; v_cost numeric; v_known boolean;
  v_method uuid; v_kind text; v_has_preorder boolean;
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
    for it in select * from public.online_order_items
              where order_id = o.id and not is_preorder loop
      perform private.online_stock_move(it.branch_id, it.variant_id, it.qty,
        'online_release_in', 'Pedido cancelado ' || o.folio);
    end loop;
    if o.coupon_code <> '' then
      update public.coupons set used_count = greatest(used_count - 1, 0)
        where business_id = o.business_id and code = o.coupon_code;
    end if;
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

  select exists (select 1 from public.online_order_items
                 where order_id = o.id and is_preorder) into v_has_preorder;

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
                 else '' end ||
            case when o.discount > 0
                 then ' · Cupón ' || o.coupon_code || ' -$' ||
                      trim(to_char(o.discount, 'FM999999990.00'))
                 else '' end ||
            case when v_has_preorder then ' · Preventa' else '' end, 300))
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
$_$;


--
-- Name: transfer_stock(uuid, uuid, uuid, integer, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.transfer_stock(p_from uuid, p_to uuid, p_variant uuid, p_qty integer, p_note text DEFAULT ''::text, p_key uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                                                                                                                                                                                                                                                                                                                                                                                                                                                    declare v_uid uuid := (select auth.uid()); v_bf uuid; v_bt uuid; v_id uuid;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                    begin
                                                                                                                                                                                                                                                                                                                                                                                                                                                                      if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                        if p_qty is null or p_qty <= 0 then raise exception 'La cantidad debe ser mayor a cero'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                          if p_from = p_to then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                            if p_key is not null then
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                perform pg_advisory_xact_lock(hashtextextended(v_uid::text || p_key::text, 0));
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    select t.id into v_id from public.inventory_transfers t where t.created_by = v_uid and t.idempotency_key = p_key;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        if found then return v_id; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            select business_id into v_bf from public.branches where id = p_from and is_active;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              select business_id into v_bt from public.branches where id = p_to and is_active;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                if v_bf is null or v_bt is null or v_bf <> v_bt then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  insert into public.inventory_transfers (business_id, from_branch_id, to_branch_id, variant_id, quantity, note, idempotency_key, created_by) values (v_bf, p_from, p_to, p_variant, p_qty, coalesce(p_note, ''), p_key, v_uid) returning id into v_id;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    -- Orden fijo por id de sucursal para evitar bloqueos cruzados
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      if p_from < p_to then
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          perform private.apply_stock_movement(p_from, p_variant, -p_qty, 'transfer_out', p_note, null, v_uid, v_id);
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              perform private.apply_stock_movement(p_to, p_variant, p_qty, 'transfer_in', p_note, null, v_uid, v_id);
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                else
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    perform private.apply_stock_movement(p_to, p_variant, p_qty, 'transfer_in', p_note, null, v_uid, v_id);
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        perform private.apply_stock_movement(p_from, p_variant, -p_qty, 'transfer_out', p_note, null, v_uid, v_id);
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          end if;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            perform private.audit('transfer_stock', 'inventory_transfers', v_id, v_bf, p_from, jsonb_build_object('to_branch', p_to, 'variant', p_variant, 'quantity', p_qty, 'note', coalesce(p_note, '')));
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              return v_id;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              end;
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              $$;


--
-- Name: update_expense(uuid, text, numeric, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_expense(p_expense uuid, p_concept text, p_amount numeric, p_date date) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
                                  declare
                                    v_uid uuid := (select auth.uid());
                                      e public.expenses%rowtype;
                                        v_amt numeric;
                                        begin
                                          if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                            select * into e from public.expenses where id = p_expense for update;
                                              if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
                                                v_amt := round(coalesce(p_amount, 0), 2);
                                                  if v_amt <= 0 or v_amt > 100000000 then raise exception 'Importe no válido'; end if;
                                                    if p_concept is null or length(trim(p_concept)) not between 1 and 200 then raise exception 'Concepto no válido'; end if;
                                                      if p_date is null then raise exception 'Fecha no válida'; end if;
                                                        if e.cash_movement_id is not null then
                                                            update public.cash_movements set amount = v_amt, note = trim(p_concept) where id = e.cash_movement_id;
                                                              end if;
                                                                update public.expenses set concept = trim(p_concept), amount = v_amt, expense_date = p_date where id = p_expense;
                                                                  perform private.audit('update_expense', 'expenses', p_expense, e.business_id, e.branch_id, jsonb_build_object('old_concept', e.concept, 'old_amount', e.amount, 'old_date', e.expense_date, 'new_concept', trim(p_concept), 'new_amount', v_amt, 'new_date', p_date));
                                                                  end;
                                                                  $$;


--
-- Name: update_online_order_delivery(uuid, numeric, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_online_order_delivery(p_order uuid, p_fee numeric, p_carrier text DEFAULT ''::text, p_tracking text DEFAULT ''::text, p_address text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare o public.online_orders%rowtype; v_paid numeric; v_total numeric; v_status text;
begin
  select * into o from public.online_orders where id = p_order for update;
  if not found or (select auth.uid()) is null
     or not private.has_business_access(o.business_id) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if o.status in ('entregado','cancelado') then
    raise exception 'Este pedido ya está % y su entrega no se puede cambiar', o.status;
  end if;
  if p_fee is null or p_fee < 0 then
    raise exception 'El costo de envío no es válido';
  end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.online_order_payments where order_id = o.id;
  v_total := o.subtotal - o.discount + round(p_fee, 2);
  if v_total < v_paid then
    raise exception 'El total con ese envío quedaría abajo de lo ya abonado (%)', v_paid;
  end if;
  -- Enviado conserva su estado; los demás se recalculan según lo pagado.
  v_status := case
    when o.status = 'enviado' then 'enviado'
    when v_paid >= v_total and v_paid > 0 then 'pagado'
    when v_paid > 0 then 'apartado'
    else 'nuevo' end;
  update public.online_orders
    set delivery_fee = round(p_fee, 2), total = v_total, status = v_status,
        carrier = left(trim(coalesce(p_carrier, '')), 80),
        tracking_number = left(trim(coalesce(p_tracking, '')), 80),
        delivery_address = case when p_address is null then delivery_address
                                else left(trim(p_address), 300) end,
        updated_at = now()
    where id = o.id;
  perform private.audit('online_delivery', 'online_orders', o.id, o.business_id, null,
    jsonb_build_object('folio', o.folio, 'delivery_fee', round(p_fee, 2),
                       'total', v_total, 'carrier', left(trim(coalesce(p_carrier, '')), 80),
                       'tracking_number', left(trim(coalesce(p_tracking, '')), 80)));
  return jsonb_build_object('status', v_status, 'delivery_fee', round(p_fee, 2),
                            'total', v_total, 'paid', v_paid,
                            'balance', v_total - v_paid);
end;
$$;


--
-- Name: update_variant(uuid, uuid, text, text, text, numeric, numeric, integer, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_variant(p_business uuid, p_variant uuid, p_sku text, p_size text, p_color text, p_price numeric, p_cost numeric, p_min integer, p_active boolean) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_uid uuid := (select auth.uid());
  v_prod uuid; v_sku text := nullif(trim(p_sku), '');
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if v_sku is not null and length(v_sku) > 60 then raise exception 'El SKU no puede tener más de 60 caracteres'; end if;
  if p_price is null or p_price < 0 or p_price > 1000000000 then raise exception 'Precio no válido'; end if;
  if p_cost is not null and (p_cost < 0 or p_cost > 1000000000) then raise exception 'Costo no válido'; end if;
  if p_min is null or p_min < 0 then raise exception 'Mínimo no válido'; end if;
  select product_id into v_prod from public.product_variants where id = p_variant and business_id = p_business;
  if v_prod is null then raise exception 'Variante no encontrada'; end if;
  if v_sku is not null and exists (select 1 from public.product_variants v where v.business_id = p_business and v.id <> p_variant and lower(v.sku) = lower(v_sku)) then
    raise exception 'El SKU % ya existe en este negocio', v_sku;
  end if;
  update public.product_variants
    set sku = v_sku, size = coalesce(nullif(trim(p_size), ''), ''), color = coalesce(nullif(trim(p_color), ''), ''),
        sale_price = p_price, min_stock = p_min, is_active = p_active
    where id = p_variant;
  if p_cost is not null then
    insert into public.variant_costs (variant_id, business_id, cost_price, updated_by, updated_at)
      values (p_variant, p_business, p_cost, v_uid, now())
      on conflict (variant_id) do update set cost_price = excluded.cost_price, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  end if;
  return v_sku;
end;
$$;


--
-- Name: validate_coupon(text, text, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.validate_coupon(p_slug text, p_code text, p_subtotal numeric) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $_$
declare
  v_code text := upper(trim(coalesce(p_code, '')));
  v_subtotal numeric := round(coalesce(p_subtotal, 0), 2);
  c public.coupons%rowtype;
  v_biz uuid;
begin
  select id into v_biz from public.businesses
    where slug = lower(trim(coalesce(p_slug, ''))) and is_active;
  if v_biz is null or v_code = '' then
    return jsonb_build_object('valid', false, 'code', v_code, 'discount', 0,
      'message', 'Ese cupón no existe. Revisa el código.');
  end if;
  select * into c from public.coupons
    where business_id = v_biz and code = v_code;
  if not found or not c.is_active then
    return jsonb_build_object('valid', false, 'code', v_code, 'discount', 0,
      'message', 'Ese cupón no existe o ya no está activo.');
  end if;
  if c.expires_at is not null and c.expires_at < now() then
    return jsonb_build_object('valid', false, 'code', v_code, 'discount', 0,
      'message', 'Ese cupón ya venció.');
  end if;
  if c.max_uses is not null and c.used_count >= c.max_uses then
    return jsonb_build_object('valid', false, 'code', v_code, 'discount', 0,
      'message', 'Ese cupón ya se agotó.');
  end if;
  if v_subtotal < c.min_subtotal then
    return jsonb_build_object('valid', false, 'code', v_code, 'discount', 0,
      'message', 'Ese cupón aplica en compras desde $' ||
        trim(to_char(c.min_subtotal, 'FM999999990.00')) || ' de productos.');
  end if;
  return jsonb_build_object('valid', true, 'code', c.code, 'kind', c.kind,
    'value', c.value,
    'discount', private.coupon_discount(c.kind, c.value, v_subtotal),
    'message', 'Cupón ' || c.code || ' aplicado.');
end;
$_$;


--
-- Name: void_purchase(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.void_purchase(p_purchase uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
declare
  v_uid uuid := (select auth.uid());
  p public.purchases%rowtype;
  it record;
  v_prev numeric;
  v_reverted jsonb := '[]'::jsonb;
  v_kept jsonb := '[]'::jsonb;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select * into p from public.purchases where id = p_purchase for update;
  if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p.status = 'voided' then raise exception 'La compra ya está anulada'; end if;
  for it in select * from public.purchase_items where purchase_id = p_purchase order by variant_id loop
    perform private.apply_stock_movement(p.branch_id, it.variant_id, -it.quantity, 'adjustment',
      left('Anulación de compra ' || coalesce(nullif(p.invoice_ref, ''), '#' || p.id::text), 300), null, v_uid, null);
    select pi.unit_cost into v_prev
      from public.purchase_items pi
      join public.purchases pu on pu.id = pi.purchase_id
      where pi.variant_id = it.variant_id
        and pi.purchase_id <> p_purchase
        and pu.status = 'completed'
      order by pu.created_at desc, pu.id desc
      limit 1;
    if found then
      update public.variant_costs set cost_price = v_prev, updated_at = now(), updated_by = v_uid
        where variant_id = it.variant_id;
      if found then
        v_reverted := v_reverted || jsonb_build_object('variant_id', it.variant_id, 'cost', v_prev);
      end if;
    else
      v_kept := v_kept || jsonb_build_object('variant_id', it.variant_id, 'cost', it.unit_cost);
    end if;
  end loop;
  update public.purchases set status = 'voided' where id = p_purchase;
  perform private.audit('void_purchase', 'purchases', p_purchase, p.business_id, p.branch_id,
    jsonb_build_object('total', p.total, 'ref', p.invoice_ref, 'supplier_id', p.supplier_id,
      'costs_reverted', v_reverted, 'costs_kept', v_kept));
end;
$$;


--
-- Name: assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    role text DEFAULT 'cashier'::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    can_discount boolean DEFAULT false NOT NULL,
    can_collect_payments boolean DEFAULT false NOT NULL,
    CONSTRAINT assignments_role_check CHECK ((role = 'cashier'::text))
);


--
-- Name: audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.audit_log (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    user_id uuid,
    business_id uuid,
    branch_id uuid,
    action text NOT NULL,
    entity text NOT NULL,
    entity_id uuid,
    detail jsonb DEFAULT '{}'::jsonb NOT NULL
);


--
-- Name: audit_log_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.audit_log ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.audit_log_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: branch_counters; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.branch_counters (
    branch_id uuid NOT NULL,
    last_ticket integer DEFAULT 0 NOT NULL
);


--
-- Name: branches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.branches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    name text NOT NULL,
    address text DEFAULT ''::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    allow_negative_stock boolean DEFAULT false NOT NULL,
    CONSTRAINT branches_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 80)))
);


--
-- Name: business_payment_info; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.business_payment_info (
    business_id uuid NOT NULL,
    bank_name text DEFAULT ''::text NOT NULL,
    account_holder text DEFAULT ''::text NOT NULL,
    clabe text DEFAULT ''::text NOT NULL,
    card_number text DEFAULT ''::text NOT NULL,
    payment_link text DEFAULT ''::text NOT NULL,
    instructions text DEFAULT ''::text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    free_shipping_from numeric(12,2),
    CONSTRAINT business_payment_info_account_holder_check CHECK ((length(account_holder) <= 120)),
    CONSTRAINT business_payment_info_bank_name_check CHECK ((length(bank_name) <= 80)),
    CONSTRAINT business_payment_info_card_number_check CHECK (((card_number = ''::text) OR (card_number ~ '^[0-9]{16}$'::text))),
    CONSTRAINT business_payment_info_clabe_check CHECK (((clabe = ''::text) OR (clabe ~ '^[0-9]{18}$'::text))),
    CONSTRAINT business_payment_info_free_shipping_from_check CHECK (((free_shipping_from IS NULL) OR (free_shipping_from > (0)::numeric))),
    CONSTRAINT business_payment_info_instructions_check CHECK ((length(instructions) <= 500)),
    CONSTRAINT business_payment_info_payment_link_check CHECK (((payment_link = ''::text) OR ((payment_link ~~ 'https://%'::text) AND (length(payment_link) <= 500))))
);


--
-- Name: businesses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.businesses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    slug text NOT NULL,
    accent_color text DEFAULT '#7c3aed'::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    allow_exchanges boolean DEFAULT false NOT NULL,
    phone text DEFAULT ''::text NOT NULL,
    CONSTRAINT businesses_accent_color_check CHECK ((accent_color ~ '^#[0-9a-fA-F]{6}$'::text)),
    CONSTRAINT businesses_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 80))),
    CONSTRAINT businesses_slug_check CHECK ((slug ~ '^[a-z0-9-]+$'::text))
);


--
-- Name: cash_movements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cash_movements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    session_id uuid NOT NULL,
    movement_type text NOT NULL,
    amount numeric(12,2) NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    idempotency_key uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cash_movements_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT cash_movements_movement_type_check CHECK ((movement_type = ANY (ARRAY['income'::text, 'expense'::text, 'withdrawal'::text]))),
    CONSTRAINT cash_movements_note_check CHECK ((length(note) <= 300))
);


--
-- Name: cash_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cash_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    cashier_id uuid NOT NULL,
    opening_amount numeric(12,2) NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    opened_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone,
    closed_by uuid,
    expected_amount numeric(12,2),
    counted_amount numeric(12,2),
    difference numeric(12,2),
    idempotency_key uuid,
    CONSTRAINT cash_sessions_check CHECK (((status = 'open'::text) = (closed_at IS NULL))),
    CONSTRAINT cash_sessions_opening_amount_check CHECK ((opening_amount >= (0)::numeric)),
    CONSTRAINT cash_sessions_status_check CHECK ((status = ANY (ARRAY['open'::text, 'closed'::text])))
);


--
-- Name: categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    name text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT categories_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 80)))
);


--
-- Name: checador_bases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_bases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    route_id uuid NOT NULL,
    name text NOT NULL,
    side text DEFAULT 'central'::text NOT NULL,
    lat numeric(9,6),
    lng numeric(9,6),
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    radius_m integer DEFAULT 100 NOT NULL,
    CONSTRAINT checador_bases_lat_check CHECK (((lat IS NULL) OR ((lat >= ('-90'::integer)::numeric) AND (lat <= (90)::numeric)))),
    CONSTRAINT checador_bases_lng_check CHECK (((lng IS NULL) OR ((lng >= ('-180'::integer)::numeric) AND (lng <= (180)::numeric)))),
    CONSTRAINT checador_bases_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT checador_bases_side_check CHECK ((side = ANY (ARRAY['central'::text, 'destino'::text])))
);


--
-- Name: checador_checkins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_checkins (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    role_id uuid NOT NULL,
    item_id uuid NOT NULL,
    checkpoint_id uuid NOT NULL,
    round_index integer NOT NULL,
    expected_at timestamp with time zone NOT NULL,
    actual_at timestamp with time zone,
    delta_minutes integer,
    status text,
    source text,
    note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_checkins_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT checador_checkins_round_check CHECK ((round_index >= 1)),
    CONSTRAINT checador_checkins_source_check CHECK (((source IS NULL) OR (source = ANY (ARRAY['gps'::text, 'manual'::text])))),
    CONSTRAINT checador_checkins_status_check CHECK (((status IS NULL) OR (status = ANY (ARRAY['a_tiempo'::text, 'tarde'::text, 'temprano'::text, 'talacha'::text, 'se_salio'::text, 'pago'::text, 'sancion'::text, 'no_subio'::text, 'no_llego'::text, 'taller'::text, 'permiso'::text, 'mantenimiento'::text, 'sin_chofer'::text, 'enfermo'::text, 'no_trabajo'::text, 'doctor'::text, 'no_hubo'::text, 'no_saco'::text, 'descompuesta'::text, 'no_arranco'::text, 'servicio'::text, 'ponchado'::text, 'vacio'::text, 'personal'::text, 'familiar'::text, 'motor'::text, 'puerta'::text, 'muelle'::text]))))
);


--
-- Name: checador_checkpoint_times; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_checkpoint_times (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    checkpoint_id uuid NOT NULL,
    band_start time without time zone NOT NULL,
    band_end time without time zone NOT NULL,
    expected_minutes integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_checkpoint_times_band_check CHECK ((band_end > band_start)),
    CONSTRAINT checador_checkpoint_times_expected_check CHECK ((expected_minutes >= 0))
);


--
-- Name: checador_checkpoints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_checkpoints (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    route_id uuid NOT NULL,
    name text NOT NULL,
    order_index integer DEFAULT 0 NOT NULL,
    direction text DEFAULT 'salida'::text NOT NULL,
    lat numeric(9,6),
    lng numeric(9,6),
    radius_m integer DEFAULT 100 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    bearing_deg numeric,
    line_length_m numeric,
    tolerance_min integer DEFAULT 3 NOT NULL,
    CONSTRAINT checador_checkpoints_direction_check CHECK ((direction = ANY (ARRAY['salida'::text, 'retorno'::text]))),
    CONSTRAINT checador_checkpoints_lat_check CHECK (((lat IS NULL) OR ((lat >= ('-90'::integer)::numeric) AND (lat <= (90)::numeric)))),
    CONSTRAINT checador_checkpoints_lng_check CHECK (((lng IS NULL) OR ((lng >= ('-180'::integer)::numeric) AND (lng <= (180)::numeric)))),
    CONSTRAINT checador_checkpoints_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT checador_checkpoints_radius_check CHECK (((radius_m >= 10) AND (radius_m <= 5000)))
);


--
-- Name: checador_departures; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_departures (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    route_id uuid NOT NULL,
    item_id uuid NOT NULL,
    round_index integer NOT NULL,
    base_id uuid,
    base_name text DEFAULT ''::text NOT NULL,
    unit_id uuid,
    departed_at timestamp with time zone NOT NULL,
    source text DEFAULT 'manual'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_departures_base_name_check CHECK ((length(base_name) <= 80)),
    CONSTRAINT checador_departures_round_check CHECK ((round_index >= 1)),
    CONSTRAINT checador_departures_source_check CHECK ((source = ANY (ARRAY['manual'::text, 'gps'::text])))
);


--
-- Name: checador_driver_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_driver_changes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    unit_id uuid NOT NULL,
    from_driver_id uuid,
    to_driver_id uuid,
    kind text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_driver_changes_kind_check CHECK ((kind = ANY (ARRAY['suplente'::text, 'definitivo'::text, 'regreso'::text])))
);


--
-- Name: checador_drivers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_drivers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    phone text DEFAULT ''::text NOT NULL,
    license text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'activo'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    license_type text DEFAULT ''::text NOT NULL,
    license_expiry date,
    has_tarjeton boolean DEFAULT false NOT NULL,
    tarjeton_folio text DEFAULT ''::text NOT NULL,
    tarjeton_expiry date,
    CONSTRAINT checador_drivers_license_check CHECK ((length(license) <= 40)),
    CONSTRAINT checador_drivers_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT checador_drivers_phone_check CHECK ((length(phone) <= 20)),
    CONSTRAINT checador_drivers_status_check CHECK ((status = ANY (ARRAY['activo'::text, 'inactivo'::text])))
);


--
-- Name: checador_permits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_permits (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    unit_id uuid NOT NULL,
    name text NOT NULL,
    expires_at date NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_permits_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT checador_permits_notes_check CHECK ((length(notes) <= 300))
);


--
-- Name: checador_positions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_positions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    unit_id uuid NOT NULL,
    role_id uuid,
    lat numeric(9,6) NOT NULL,
    lng numeric(9,6) NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_positions_lat_check CHECK (((lat >= ('-90'::integer)::numeric) AND (lat <= (90)::numeric))),
    CONSTRAINT checador_positions_lng_check CHECK (((lng >= ('-180'::integer)::numeric) AND (lng <= (180)::numeric)))
);


--
-- Name: checador_report_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_report_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    route_id uuid NOT NULL,
    work_date date NOT NULL,
    unit_number text DEFAULT ''::text NOT NULL,
    entry_type text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_report_entries_note_check CHECK ((length(note) <= 500)),
    CONSTRAINT checador_report_entries_type_check CHECK ((entry_type = ANY (ARRAY['taller'::text, 'permiso'::text, 'se_salio'::text, 'sancion'::text, 'otro'::text]))),
    CONSTRAINT checador_report_entries_unit_check CHECK ((length(unit_number) <= 20))
);


--
-- Name: checador_role_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_role_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    role_id uuid NOT NULL,
    unit_id uuid,
    order_index integer DEFAULT 0 NOT NULL,
    departure_time time without time zone NOT NULL,
    driver_id uuid,
    mark text DEFAULT ''::text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_role_items_mark_check CHECK ((length(mark) <= 10)),
    CONSTRAINT checador_role_items_note_check CHECK ((length(note) <= 300))
);


--
-- Name: checador_role_rounds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_role_rounds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    item_id uuid NOT NULL,
    round_index integer NOT NULL,
    central_at time without time zone,
    destination_at time without time zone,
    status text,
    note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_role_rounds_index_check CHECK ((round_index >= 1)),
    CONSTRAINT checador_role_rounds_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT checador_role_rounds_status_check CHECK (((status IS NULL) OR (status = ANY (ARRAY['talacha'::text, 'se_salio'::text, 'pago'::text, 'sancion'::text, 'no_subio'::text, 'no_llego'::text, 'taller'::text, 'permiso'::text, 'mantenimiento'::text, 'sin_chofer'::text, 'enfermo'::text, 'no_trabajo'::text, 'doctor'::text, 'no_hubo'::text, 'no_saco'::text, 'descompuesta'::text, 'no_arranco'::text, 'servicio'::text, 'ponchado'::text, 'vacio'::text, 'personal'::text, 'familiar'::text, 'motor'::text, 'puerta'::text, 'muelle'::text]))))
);


--
-- Name: checador_role_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_role_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    route_id uuid NOT NULL,
    name text DEFAULT 'Base'::text NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_role_templates_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT checador_role_templates_notes_check CHECK ((length(notes) <= 1000))
);


--
-- Name: checador_roles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_roles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    route_id uuid NOT NULL,
    work_date date NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    status text DEFAULT 'programado'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_roles_notes_check CHECK ((length(notes) <= 2000)),
    CONSTRAINT checador_roles_status_check CHECK ((status = ANY (ARRAY['programado'::text, 'en_curso'::text, 'terminado'::text])))
);


--
-- Name: checador_route_access; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_route_access (
    user_id uuid NOT NULL,
    route_id uuid NOT NULL,
    granted_by uuid,
    granted_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: checador_route_paths; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_route_paths (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    route_id uuid NOT NULL,
    order_index integer NOT NULL,
    lat double precision NOT NULL,
    lng double precision NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_route_paths_lat_check CHECK (((lat >= ('-90'::integer)::double precision) AND (lat <= (90)::double precision))),
    CONSTRAINT checador_route_paths_lng_check CHECK (((lng >= ('-180'::integer)::double precision) AND (lng <= (180)::double precision))),
    CONSTRAINT checador_route_paths_order_check CHECK ((order_index >= 0))
);


--
-- Name: checador_routes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_routes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    format text DEFAULT 'vueltas'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_routes_description_check CHECK ((length(description) <= 300)),
    CONSTRAINT checador_routes_format_check CHECK ((format = ANY (ARRAY['vueltas'::text, 'salidas'::text]))),
    CONSTRAINT checador_routes_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80)))
);


--
-- Name: checador_units; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_units (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    unit_number text NOT NULL,
    plates text DEFAULT ''::text NOT NULL,
    brand text DEFAULT ''::text NOT NULL,
    model_year integer,
    status text DEFAULT 'activa'::text NOT NULL,
    driver_id uuid,
    notes text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    route_id uuid,
    model text DEFAULT ''::text NOT NULL,
    substitute_driver_id uuid,
    substitute_since date,
    concession_number text DEFAULT ''::text NOT NULL,
    concession_expiry date,
    insurance_policy text DEFAULT ''::text NOT NULL,
    insurance_expiry date,
    circulation_expiry date,
    CONSTRAINT checador_units_brand_check CHECK ((length(brand) <= 60)),
    CONSTRAINT checador_units_notes_check CHECK ((length(notes) <= 300)),
    CONSTRAINT checador_units_number_check CHECK (((length(unit_number) >= 1) AND (length(unit_number) <= 20))),
    CONSTRAINT checador_units_plates_check CHECK ((length(plates) <= 20)),
    CONSTRAINT checador_units_status_check CHECK ((status = ANY (ARRAY['activa'::text, 'taller'::text, 'fuera'::text]))),
    CONSTRAINT checador_units_year_check CHECK (((model_year IS NULL) OR ((model_year >= 1980) AND (model_year <= 2100))))
);


--
-- Name: checador_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_users (
    user_id uuid NOT NULL,
    level text DEFAULT 'checador'::text NOT NULL,
    name text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_users_level_check CHECK ((level = ANY (ARRAY['dueno'::text, 'jefe'::text, 'checador'::text]))),
    CONSTRAINT checador_users_name_check CHECK ((length(name) <= 120))
);


--
-- Name: checador_workshops; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checador_workshops (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    unit_id uuid NOT NULL,
    work_date date NOT NULL,
    description text NOT NULL,
    cost numeric(12,2) DEFAULT 0 NOT NULL,
    status text DEFAULT 'programado'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checador_workshops_cost_check CHECK ((cost >= (0)::numeric)),
    CONSTRAINT checador_workshops_description_check CHECK (((length(description) >= 1) AND (length(description) <= 300))),
    CONSTRAINT checador_workshops_status_check CHECK ((status = ANY (ARRAY['programado'::text, 'en_taller'::text, 'terminado'::text])))
);


--
-- Name: coupons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.coupons (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    code text NOT NULL,
    kind text NOT NULL,
    value numeric(12,2) NOT NULL,
    min_subtotal numeric(12,2) DEFAULT 0 NOT NULL,
    max_uses integer,
    used_count integer DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT coupons_check CHECK (((kind <> 'percent'::text) OR (value <= (100)::numeric))),
    CONSTRAINT coupons_code_check CHECK ((code ~ '^[A-Z0-9][A-Z0-9_-]{2,23}$'::text)),
    CONSTRAINT coupons_kind_check CHECK ((kind = ANY (ARRAY['percent'::text, 'fixed'::text]))),
    CONSTRAINT coupons_max_uses_check CHECK (((max_uses IS NULL) OR (max_uses > 0))),
    CONSTRAINT coupons_min_subtotal_check CHECK ((min_subtotal >= (0)::numeric)),
    CONSTRAINT coupons_used_count_check CHECK ((used_count >= 0)),
    CONSTRAINT coupons_value_check CHECK ((value > (0)::numeric))
);


--
-- Name: credit_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credit_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    credit_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    session_id uuid NOT NULL,
    cashier_id uuid NOT NULL,
    payment_method_id uuid NOT NULL,
    amount numeric(12,2) NOT NULL,
    balance_before numeric(12,2) NOT NULL,
    balance_after numeric(12,2) NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    charged_amount numeric(12,2),
    surcharge_amount numeric(12,2) DEFAULT 0 NOT NULL,
    fee_amount numeric(12,2) DEFAULT 0 NOT NULL,
    CONSTRAINT credit_payments_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT credit_payments_charged_check CHECK (((charged_amount IS NULL) OR (charged_amount = (amount + surcharge_amount)))),
    CONSTRAINT credit_payments_check CHECK ((balance_after = (balance_before - amount)))
);


--
-- Name: credits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credits (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    sale_id uuid NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    original_amount numeric(12,2) NOT NULL,
    balance numeric(12,2) NOT NULL,
    status text DEFAULT 'open'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT credits_balance_check CHECK ((balance >= (0)::numeric)),
    CONSTRAINT credits_check CHECK ((balance <= original_amount)),
    CONSTRAINT credits_check1 CHECK (((status = 'paid'::text) = (balance = (0)::numeric))),
    CONSTRAINT credits_original_amount_check CHECK ((original_amount > (0)::numeric)),
    CONSTRAINT credits_status_check CHECK ((status = ANY (ARRAY['open'::text, 'paid'::text])))
);


--
-- Name: customers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    name text NOT NULL,
    phone text DEFAULT ''::text NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT customers_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 120))),
    CONSTRAINT customers_notes_check CHECK ((length(notes) <= 300)),
    CONSTRAINT customers_phone_check CHECK ((length(phone) <= 30))
);


--
-- Name: delivery_zones; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.delivery_zones (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    name text NOT NULL,
    method text DEFAULT 'domicilio'::text NOT NULL,
    fee numeric(12,2) DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT delivery_zones_fee_check CHECK ((fee >= (0)::numeric)),
    CONSTRAINT delivery_zones_method_check CHECK ((method = ANY (ARRAY['punto'::text, 'domicilio'::text, 'paqueteria'::text]))),
    CONSTRAINT delivery_zones_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 2) AND (length(TRIM(BOTH FROM name)) <= 80)))
);


--
-- Name: employee_devices; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.employee_devices (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    secret_hash text NOT NULL,
    label text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_used_at timestamp with time zone,
    revoked_at timestamp with time zone,
    CONSTRAINT employee_devices_label_check CHECK ((length(label) <= 60))
);


--
-- Name: employee_pins; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.employee_pins (
    user_id uuid NOT NULL,
    pin_hash text NOT NULL,
    failed_attempts integer DEFAULT 0 NOT NULL,
    locked_until timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    disabled boolean DEFAULT false NOT NULL
);


--
-- Name: error_reports; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.error_reports (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    business_id uuid,
    branch_id uuid,
    user_id uuid,
    message text NOT NULL,
    stack text,
    url text,
    source text
);


--
-- Name: exchange_costs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.exchange_costs (
    exchange_id uuid NOT NULL,
    business_id uuid NOT NULL,
    original_unit_cost numeric(12,2) NOT NULL,
    new_unit_cost numeric(12,2) NOT NULL,
    cost_known boolean NOT NULL,
    CONSTRAINT exchange_costs_new_unit_cost_check CHECK ((new_unit_cost >= (0)::numeric)),
    CONSTRAINT exchange_costs_original_unit_cost_check CHECK ((original_unit_cost >= (0)::numeric))
);


--
-- Name: expenses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.expenses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    concept text NOT NULL,
    amount numeric(12,2) NOT NULL,
    expense_date date DEFAULT CURRENT_DATE NOT NULL,
    session_id uuid,
    cash_movement_id uuid,
    idempotency_key uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT expenses_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT expenses_concept_check CHECK (((length(TRIM(BOTH FROM concept)) >= 1) AND (length(TRIM(BOTH FROM concept)) <= 200)))
);


--
-- Name: finance_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    type text NOT NULL,
    name text NOT NULL,
    currency text DEFAULT 'MXN'::text NOT NULL,
    initial_balance numeric(14,2) DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_accounts_currency_check CHECK ((length(currency) = 3)),
    CONSTRAINT finance_accounts_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT finance_accounts_type_check CHECK ((type = ANY (ARRAY['efectivo'::text, 'banco'::text, 'ahorro'::text, 'debito'::text, 'credito'::text, 'inversion'::text, 'activo'::text, 'prestamo'::text, 'hipoteca'::text, 'deuda'::text, 'por_cobrar'::text])))
);


--
-- Name: finance_budgets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_budgets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    category_id uuid,
    group_name text,
    period text NOT NULL,
    limit_amount numeric(14,2) NOT NULL,
    alert_threshold numeric(5,2) DEFAULT 80 NOT NULL,
    custom_start date,
    custom_end date,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_budgets_alert_threshold_check CHECK (((alert_threshold >= (0)::numeric) AND (alert_threshold <= (100)::numeric))),
    CONSTRAINT finance_budgets_custom_period_check CHECK (((period <> 'personalizado'::text) OR ((custom_start IS NOT NULL) AND (custom_end IS NOT NULL) AND (custom_end >= custom_start)))),
    CONSTRAINT finance_budgets_group_name_check CHECK (((group_name IS NULL) OR (length(group_name) <= 60))),
    CONSTRAINT finance_budgets_limit_amount_check CHECK ((limit_amount > (0)::numeric)),
    CONSTRAINT finance_budgets_period_check CHECK ((period = ANY (ARRAY['diario'::text, 'semanal'::text, 'mensual'::text, 'trimestral'::text, 'anual'::text, 'personalizado'::text]))),
    CONSTRAINT finance_budgets_scope_xor_check CHECK (((category_id IS NULL) <> (group_name IS NULL)))
);


--
-- Name: finance_categories; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_categories (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    group_name text DEFAULT ''::text NOT NULL,
    kind text NOT NULL,
    icon text DEFAULT ''::text NOT NULL,
    color text DEFAULT '#166534'::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_categories_color_check CHECK ((length(color) <= 12)),
    CONSTRAINT finance_categories_group_name_check CHECK ((length(group_name) <= 60)),
    CONSTRAINT finance_categories_icon_check CHECK ((length(icon) <= 40)),
    CONSTRAINT finance_categories_kind_check CHECK ((kind = ANY (ARRAY['gasto'::text, 'ingreso'::text]))),
    CONSTRAINT finance_categories_name_check CHECK (((length(name) >= 1) AND (length(name) <= 60)))
);


--
-- Name: finance_credit_cards; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_credit_cards (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    account_id uuid NOT NULL,
    credit_limit numeric(14,2) NOT NULL,
    closing_day integer NOT NULL,
    payment_due_day integer NOT NULL,
    billing_cycle text DEFAULT 'mensual'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_credit_cards_billing_cycle_check CHECK ((length(billing_cycle) <= 40)),
    CONSTRAINT finance_credit_cards_closing_day_check CHECK (((closing_day >= 1) AND (closing_day <= 31))),
    CONSTRAINT finance_credit_cards_credit_limit_check CHECK ((credit_limit > (0)::numeric)),
    CONSTRAINT finance_credit_cards_payment_due_day_check CHECK (((payment_due_day >= 1) AND (payment_due_day <= 31)))
);


--
-- Name: finance_debt_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_debt_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    debt_id uuid NOT NULL,
    amount numeric(12,2) NOT NULL,
    paid_at timestamp with time zone DEFAULT now() NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    CONSTRAINT finance_debt_payments_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT finance_debt_payments_note_check CHECK ((length(note) <= 300))
);


--
-- Name: finance_debts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_debts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    direction text NOT NULL,
    person text NOT NULL,
    total numeric(12,2) NOT NULL,
    paid numeric(12,2) DEFAULT 0 NOT NULL,
    due_date date,
    note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_debts_direction_check CHECK ((direction = ANY (ARRAY['por_pagar'::text, 'por_cobrar'::text]))),
    CONSTRAINT finance_debts_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT finance_debts_paid_check CHECK (((paid >= (0)::numeric) AND (paid <= total))),
    CONSTRAINT finance_debts_person_check CHECK (((length(person) >= 1) AND (length(person) <= 80))),
    CONSTRAINT finance_debts_total_check CHECK ((total > (0)::numeric))
);


--
-- Name: finance_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    scope text NOT NULL,
    kind text NOT NULL,
    amount numeric(12,2) NOT NULL,
    category text DEFAULT ''::text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    entry_date date DEFAULT CURRENT_DATE NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_entries_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT finance_entries_category_check CHECK ((length(category) <= 60)),
    CONSTRAINT finance_entries_kind_check CHECK ((kind = ANY (ARRAY['ingreso'::text, 'egreso'::text]))),
    CONSTRAINT finance_entries_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT finance_entries_scope_check CHECK ((scope = ANY (ARRAY['personal'::text, 'negocio'::text])))
);


--
-- Name: finance_exchange_rates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_exchange_rates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    currency text NOT NULL,
    rate numeric(14,6) NOT NULL,
    rate_date date DEFAULT CURRENT_DATE NOT NULL,
    source text DEFAULT 'manual'::text NOT NULL,
    CONSTRAINT finance_exchange_rates_currency_check CHECK (((length(currency) = 3) AND (currency <> 'MXN'::text))),
    CONSTRAINT finance_exchange_rates_rate_check CHECK ((rate > (0)::numeric)),
    CONSTRAINT finance_exchange_rates_source_check CHECK ((length(source) <= 60))
);


--
-- Name: finance_household_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_household_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    household_id uuid NOT NULL,
    user_id uuid,
    invited_email text NOT NULL,
    role text DEFAULT 'ver'::text NOT NULL,
    status text DEFAULT 'pendiente'::text NOT NULL,
    invited_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_household_members_email_check CHECK (((length(invited_email) >= 3) AND (length(invited_email) <= 200))),
    CONSTRAINT finance_household_members_role_check CHECK ((role = ANY (ARRAY['ver'::text, 'editar'::text]))),
    CONSTRAINT finance_household_members_status_check CHECK ((status = ANY (ARRAY['pendiente'::text, 'activo'::text]))),
    CONSTRAINT finance_household_members_user_status_check CHECK ((((status = 'activo'::text) AND (user_id IS NOT NULL)) OR ((status = 'pendiente'::text) AND (user_id IS NULL))))
);


--
-- Name: finance_households; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_households (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    owner_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_households_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80)))
);


--
-- Name: finance_import_batches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_import_batches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    filename text NOT NULL,
    imported_at timestamp with time zone DEFAULT now() NOT NULL,
    rows_total integer DEFAULT 0 NOT NULL,
    imported_count integer DEFAULT 0 NOT NULL,
    skipped_duplicates integer DEFAULT 0 NOT NULL,
    errors_count integer DEFAULT 0 NOT NULL,
    CONSTRAINT finance_import_batches_errors_count_check CHECK ((errors_count >= 0)),
    CONSTRAINT finance_import_batches_filename_check CHECK (((length(filename) >= 1) AND (length(filename) <= 200))),
    CONSTRAINT finance_import_batches_imported_count_check CHECK ((imported_count >= 0)),
    CONSTRAINT finance_import_batches_rows_total_check CHECK ((rows_total >= 0)),
    CONSTRAINT finance_import_batches_skipped_duplicates_check CHECK ((skipped_duplicates >= 0))
);


--
-- Name: finance_installments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_installments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    transaction_id uuid NOT NULL,
    months_total integer NOT NULL,
    months_paid integer DEFAULT 0 NOT NULL,
    monthly_amount numeric(14,2) NOT NULL,
    interest_rate numeric(6,4) DEFAULT 0 NOT NULL,
    start_date date NOT NULL,
    CONSTRAINT finance_installments_interest_rate_check CHECK ((interest_rate >= (0)::numeric)),
    CONSTRAINT finance_installments_monthly_amount_check CHECK ((monthly_amount > (0)::numeric)),
    CONSTRAINT finance_installments_months_paid_check CHECK ((months_paid >= 0)),
    CONSTRAINT finance_installments_months_paid_total_check CHECK ((months_paid <= months_total)),
    CONSTRAINT finance_installments_months_total_check CHECK ((months_total >= 1))
);


--
-- Name: finance_loan_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_loan_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    loan_id uuid NOT NULL,
    amount numeric(12,2) NOT NULL,
    paid_at timestamp with time zone DEFAULT now() NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    CONSTRAINT finance_loan_payments_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT finance_loan_payments_note_check CHECK ((length(note) <= 300))
);


--
-- Name: finance_loans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_loans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    direction text NOT NULL,
    person text NOT NULL,
    total numeric(12,2) NOT NULL,
    paid numeric(12,2) DEFAULT 0 NOT NULL,
    due_date date,
    note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_loans_direction_check CHECK ((direction = ANY (ARRAY['otorgado'::text, 'obtenido'::text]))),
    CONSTRAINT finance_loans_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT finance_loans_paid_check CHECK (((paid >= (0)::numeric) AND (paid <= total))),
    CONSTRAINT finance_loans_person_check CHECK (((length(person) >= 1) AND (length(person) <= 80))),
    CONSTRAINT finance_loans_total_check CHECK ((total > (0)::numeric))
);


--
-- Name: finance_payees; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_payees (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    kind text DEFAULT 'comercio'::text NOT NULL,
    CONSTRAINT finance_payees_kind_check CHECK ((kind = ANY (ARRAY['beneficiario'::text, 'comercio'::text]))),
    CONSTRAINT finance_payees_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80)))
);


--
-- Name: finance_recurring_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_recurring_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    type text NOT NULL,
    account_id uuid NOT NULL,
    dest_account_id uuid,
    amount numeric(14,2) NOT NULL,
    category_id uuid,
    payee_id uuid,
    frequency text NOT NULL,
    "interval" integer DEFAULT 1 NOT NULL,
    next_date date NOT NULL,
    end_date date,
    is_active boolean DEFAULT true NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    transfer_fee numeric(14,2) DEFAULT 0 NOT NULL,
    CONSTRAINT finance_recurring_rules_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT finance_recurring_rules_frequency_check CHECK ((frequency = ANY (ARRAY['diario'::text, 'semanal'::text, 'quincenal'::text, 'mensual'::text, 'anual'::text]))),
    CONSTRAINT finance_recurring_rules_interval_check CHECK (("interval" >= 1)),
    CONSTRAINT finance_recurring_rules_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT finance_recurring_rules_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT finance_recurring_rules_transfer_dest_check CHECK ((((type = 'transferencia'::text) AND (dest_account_id IS NOT NULL) AND (dest_account_id <> account_id)) OR ((type <> 'transferencia'::text) AND (dest_account_id IS NULL)))),
    CONSTRAINT finance_recurring_rules_transfer_fee_check CHECK ((transfer_fee >= (0)::numeric)),
    CONSTRAINT finance_recurring_rules_transfer_fee_only_check CHECK (((transfer_fee = (0)::numeric) OR (type = 'transferencia'::text))),
    CONSTRAINT finance_recurring_rules_type_check CHECK ((type = ANY (ARRAY['gasto'::text, 'ingreso'::text, 'transferencia'::text])))
);


--
-- Name: finance_savings_goals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_savings_goals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    target_amount numeric(14,2) NOT NULL,
    target_date date,
    account_id uuid,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_savings_goals_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT finance_savings_goals_target_amount_check CHECK ((target_amount > (0)::numeric))
);


--
-- Name: finance_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    color text DEFAULT '#166534'::text NOT NULL,
    CONSTRAINT finance_tags_color_check CHECK ((length(color) <= 12)),
    CONSTRAINT finance_tags_name_check CHECK (((length(name) >= 1) AND (length(name) <= 40)))
);


--
-- Name: finance_transaction_splits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_transaction_splits (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    transaction_id uuid NOT NULL,
    category_id uuid NOT NULL,
    amount numeric(14,2) NOT NULL,
    CONSTRAINT finance_transaction_splits_amount_check CHECK ((amount > (0)::numeric))
);


--
-- Name: finance_transaction_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_transaction_tags (
    transaction_id uuid NOT NULL,
    tag_id uuid NOT NULL
);


--
-- Name: finance_transactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_transactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    type text NOT NULL,
    account_id uuid NOT NULL,
    dest_account_id uuid,
    amount numeric(14,2) NOT NULL,
    currency text DEFAULT 'MXN'::text NOT NULL,
    exchange_rate numeric(14,6),
    occurred_at timestamp with time zone DEFAULT now() NOT NULL,
    category_id uuid,
    note text DEFAULT ''::text NOT NULL,
    payee_id uuid,
    status text DEFAULT 'confirmado'::text NOT NULL,
    attachment_ref text,
    is_recurring boolean DEFAULT false NOT NULL,
    recurring_rule_id uuid,
    transfer_fee numeric(14,2) DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    deleted_at timestamp with time zone,
    trip_id uuid,
    CONSTRAINT finance_transactions_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT finance_transactions_attachment_ref_check CHECK (((attachment_ref IS NULL) OR (length(attachment_ref) <= 300))),
    CONSTRAINT finance_transactions_currency_check CHECK ((length(currency) = 3)),
    CONSTRAINT finance_transactions_exchange_rate_check CHECK (((exchange_rate IS NULL) OR (exchange_rate > (0)::numeric))),
    CONSTRAINT finance_transactions_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT finance_transactions_status_check CHECK ((status = ANY (ARRAY['pendiente'::text, 'confirmado'::text, 'conciliado'::text]))),
    CONSTRAINT finance_transactions_transfer_dest_check CHECK ((((type = 'transferencia'::text) AND (dest_account_id IS NOT NULL) AND (dest_account_id <> account_id)) OR ((type <> 'transferencia'::text) AND (dest_account_id IS NULL)))),
    CONSTRAINT finance_transactions_transfer_fee_check CHECK ((transfer_fee >= (0)::numeric)),
    CONSTRAINT finance_transactions_transfer_fee_only_check CHECK (((transfer_fee = (0)::numeric) OR (type = 'transferencia'::text))),
    CONSTRAINT finance_transactions_type_check CHECK ((type = ANY (ARRAY['gasto'::text, 'ingreso'::text, 'transferencia'::text])))
);


--
-- Name: finance_trips; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_trips (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    start_date date NOT NULL,
    end_date date,
    currency text DEFAULT 'MXN'::text NOT NULL,
    budget_amount numeric(14,2) DEFAULT 0 NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT finance_trips_budget_check CHECK ((budget_amount >= (0)::numeric)),
    CONSTRAINT finance_trips_currency_check CHECK ((length(currency) = 3)),
    CONSTRAINT finance_trips_dates_check CHECK (((end_date IS NULL) OR (end_date >= start_date))),
    CONSTRAINT finance_trips_name_check CHECK (((length(name) >= 1) AND (length(name) <= 80))),
    CONSTRAINT finance_trips_note_check CHECK ((length(note) <= 300))
);


--
-- Name: finance_user_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.finance_user_settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    pin_hash text,
    pin_salt text,
    lock_timeout_minutes integer DEFAULT 5 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    read_only boolean DEFAULT false NOT NULL,
    dashboard_layout jsonb,
    CONSTRAINT finance_user_settings_lock_timeout_check CHECK (((lock_timeout_minutes >= 0) AND (lock_timeout_minutes <= 120))),
    CONSTRAINT finance_user_settings_pin_check CHECK ((((pin_hash IS NULL) AND (pin_salt IS NULL)) OR ((pin_hash IS NOT NULL) AND (pin_salt IS NOT NULL))))
);


--
-- Name: inventory_movements; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_movements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    movement_type text NOT NULL,
    quantity_delta integer NOT NULL,
    quantity_after integer NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    transfer_id uuid,
    idempotency_key uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inventory_movements_movement_type_check CHECK ((movement_type = ANY (ARRAY['initial'::text, 'purchase_in'::text, 'adjustment'::text, 'sale_out'::text, 'sale_return_in'::text, 'sale_cancel_in'::text, 'transfer_out'::text, 'transfer_in'::text, 'exchange_in'::text, 'exchange_out'::text, 'online_reserve_out'::text, 'online_release_in'::text]))),
    CONSTRAINT inventory_movements_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT inventory_movements_quantity_delta_check CHECK ((quantity_delta <> 0))
);


--
-- Name: inventory_transfers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inventory_transfers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    from_branch_id uuid NOT NULL,
    to_branch_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    quantity integer NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    idempotency_key uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inventory_transfers_check CHECK ((from_branch_id <> to_branch_id)),
    CONSTRAINT inventory_transfers_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT inventory_transfers_quantity_check CHECK ((quantity > 0))
);


--
-- Name: online_order_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.online_order_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_id uuid NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    product_name text NOT NULL,
    variant_label text DEFAULT ''::text NOT NULL,
    qty integer NOT NULL,
    unit_price numeric(12,2) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    is_preorder boolean DEFAULT false NOT NULL,
    CONSTRAINT online_order_items_product_name_check CHECK (((length(product_name) >= 1) AND (length(product_name) <= 120))),
    CONSTRAINT online_order_items_qty_check CHECK (((qty >= 1) AND (qty <= 10))),
    CONSTRAINT online_order_items_unit_price_check CHECK ((unit_price >= (0)::numeric)),
    CONSTRAINT online_order_items_variant_label_check CHECK ((length(variant_label) <= 80))
);


--
-- Name: online_order_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.online_order_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_id uuid NOT NULL,
    business_id uuid NOT NULL,
    amount numeric(12,2) NOT NULL,
    method text NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT online_order_payments_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT online_order_payments_method_check CHECK ((method = ANY (ARRAY['transferencia'::text, 'efectivo'::text, 'tarjeta'::text]))),
    CONSTRAINT online_order_payments_note_check CHECK ((length(note) <= 200))
);


--
-- Name: online_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.online_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    folio text NOT NULL,
    customer_name text NOT NULL,
    customer_phone text NOT NULL,
    status text DEFAULT 'nuevo'::text NOT NULL,
    total numeric(12,2) NOT NULL,
    expires_at timestamp with time zone,
    sale_id uuid,
    notes text DEFAULT ''::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    subtotal numeric(12,2) NOT NULL,
    delivery_method text DEFAULT 'punto'::text NOT NULL,
    delivery_zone_id uuid,
    delivery_fee numeric(12,2) DEFAULT 0 NOT NULL,
    delivery_address text DEFAULT ''::text NOT NULL,
    delivery_reference text DEFAULT ''::text NOT NULL,
    carrier text DEFAULT ''::text NOT NULL,
    tracking_number text DEFAULT ''::text NOT NULL,
    coupon_code text DEFAULT ''::text NOT NULL,
    discount numeric(12,2) DEFAULT 0 NOT NULL,
    CONSTRAINT online_orders_customer_name_check CHECK (((length(TRIM(BOTH FROM customer_name)) >= 2) AND (length(TRIM(BOTH FROM customer_name)) <= 80))),
    CONSTRAINT online_orders_customer_phone_check CHECK ((customer_phone ~ '^[0-9]{10}$'::text)),
    CONSTRAINT online_orders_delivery_fee_check CHECK (((delivery_fee >= (0)::numeric) AND (subtotal >= (0)::numeric))),
    CONSTRAINT online_orders_delivery_method_check CHECK ((delivery_method = ANY (ARRAY['punto'::text, 'domicilio'::text, 'paqueteria'::text]))),
    CONSTRAINT online_orders_discount_check CHECK (((discount >= (0)::numeric) AND (discount <= subtotal))),
    CONSTRAINT online_orders_folio_check CHECK (((length(TRIM(BOTH FROM folio)) >= 3) AND (length(TRIM(BOTH FROM folio)) <= 20))),
    CONSTRAINT online_orders_notes_check CHECK ((length(notes) <= 300)),
    CONSTRAINT online_orders_status_check CHECK ((status = ANY (ARRAY['nuevo'::text, 'apartado'::text, 'pagado'::text, 'enviado'::text, 'entregado'::text, 'cancelado'::text]))),
    CONSTRAINT online_orders_total_check CHECK ((total >= (0)::numeric))
);


--
-- Name: payment_methods; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.payment_methods (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    fee_percent numeric,
    fee_fixed numeric DEFAULT 0 NOT NULL,
    fee_iva boolean DEFAULT true NOT NULL,
    CONSTRAINT payment_methods_kind_check CHECK ((kind = ANY (ARRAY['cash'::text, 'card'::text, 'transfer'::text, 'other'::text]))),
    CONSTRAINT payment_methods_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 40)))
);


--
-- Name: product_variants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_variants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    product_id uuid NOT NULL,
    sku text,
    size text DEFAULT ''::text NOT NULL,
    color text DEFAULT ''::text NOT NULL,
    sale_price numeric(12,2) NOT NULL,
    min_stock integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT product_variants_color_check CHECK ((length(color) <= 40)),
    CONSTRAINT product_variants_min_stock_check CHECK ((min_stock >= 0)),
    CONSTRAINT product_variants_sale_price_check CHECK ((sale_price >= (0)::numeric)),
    CONSTRAINT product_variants_size_check CHECK ((length(size) <= 30)),
    CONSTRAINT product_variants_sku_check CHECK (((length(TRIM(BOTH FROM sku)) >= 1) AND (length(TRIM(BOTH FROM sku)) <= 60)))
);


--
-- Name: products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    category_id uuid,
    name text NOT NULL,
    brand text DEFAULT ''::text NOT NULL,
    compatible_models text[] DEFAULT '{}'::text[] NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    online_published boolean DEFAULT false NOT NULL,
    online_featured boolean DEFAULT false NOT NULL,
    online_price numeric(12,2),
    image_url text DEFAULT ''::text NOT NULL,
    sale_mode text DEFAULT 'normal'::text NOT NULL,
    preorder_goal integer,
    preorder_closes_at timestamp with time zone,
    CONSTRAINT products_brand_check CHECK ((length(brand) <= 80)),
    CONSTRAINT products_description_check CHECK ((length(description) <= 500)),
    CONSTRAINT products_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 120))),
    CONSTRAINT products_online_price_check CHECK (((online_price IS NULL) OR (online_price >= (0)::numeric))),
    CONSTRAINT products_preorder_goal_check CHECK (((preorder_goal IS NULL) OR (preorder_goal > 0))),
    CONSTRAINT products_preventa_completa_check CHECK (((sale_mode = 'normal'::text) OR ((preorder_goal IS NOT NULL) AND (preorder_closes_at IS NOT NULL)))),
    CONSTRAINT products_sale_mode_check CHECK ((sale_mode = ANY (ARRAY['normal'::text, 'preventa'::text])))
);


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    full_name text DEFAULT ''::text NOT NULL,
    is_owner boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    display_name text
);


--
-- Name: purchase_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.purchase_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    purchase_id uuid NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    quantity integer NOT NULL,
    unit_cost numeric(12,2) NOT NULL,
    line_total numeric(12,2) NOT NULL,
    CONSTRAINT purchase_items_line_total_check CHECK ((line_total >= (0)::numeric)),
    CONSTRAINT purchase_items_quantity_check CHECK (((quantity >= 1) AND (quantity <= 100000))),
    CONSTRAINT purchase_items_unit_cost_check CHECK ((unit_cost >= (0)::numeric))
);


--
-- Name: purchases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.purchases (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    supplier_id uuid,
    invoice_ref text DEFAULT ''::text NOT NULL,
    purchase_date date DEFAULT CURRENT_DATE NOT NULL,
    total numeric(12,2) NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    idempotency_key uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'completed'::text NOT NULL,
    CONSTRAINT purchases_invoice_ref_check CHECK ((length(invoice_ref) <= 60)),
    CONSTRAINT purchases_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT purchases_status_check CHECK ((status = ANY (ARRAY['completed'::text, 'voided'::text]))),
    CONSTRAINT purchases_total_check CHECK ((total >= (0)::numeric))
);


--
-- Name: quiniela_matches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quiniela_matches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    round_id uuid NOT NULL,
    "position" integer,
    home_team text NOT NULL,
    away_team text NOT NULL,
    home_logo_url text,
    away_logo_url text,
    kickoff timestamp with time zone,
    result text,
    espn_event_id text,
    home_short text,
    away_short text,
    home_score integer,
    away_score integer,
    status text DEFAULT 'scheduled'::text NOT NULL,
    league text DEFAULT 'Liga MX'::text,
    CONSTRAINT quiniela_matches_result_check CHECK ((result = ANY (ARRAY['home'::text, 'draw'::text, 'away'::text])))
);


--
-- Name: quiniela_picks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quiniela_picks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    round_id uuid,
    participant_id uuid NOT NULL,
    match_id uuid NOT NULL,
    pick text NOT NULL,
    points integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT quiniela_picks_pick_check CHECK ((pick = ANY (ARRAY['home'::text, 'draw'::text, 'away'::text])))
);


--
-- Name: quiniela_publications; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quiniela_publications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    round_id uuid NOT NULL,
    kind text,
    url text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    match_id uuid,
    channel text,
    text text,
    CONSTRAINT quiniela_publications_kind_check CHECK ((kind = ANY (ARRAY['image'::text, 'link'::text])))
);


--
-- Name: quiniela_push_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quiniela_push_subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    participant_id uuid NOT NULL,
    endpoint text NOT NULL,
    p256dh text NOT NULL,
    auth text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: quiniela_push_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quiniela_push_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    token text NOT NULL,
    platform text DEFAULT 'android'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: quiniela_rounds; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quiniela_rounds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    code text NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    closes_at timestamp with time zone,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT quiniela_rounds_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'open'::text, 'closed'::text])))
);


--
-- Name: sale_exchange_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sale_exchange_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    exchange_id uuid NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    payment_method_id uuid NOT NULL,
    amount numeric(12,2) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    base_amount numeric(12,2),
    surcharge_amount numeric(12,2) DEFAULT 0 NOT NULL,
    fee_amount numeric(12,2) DEFAULT 0 NOT NULL,
    CONSTRAINT sale_exchange_payments_amount_check CHECK ((amount > (0)::numeric)),
    CONSTRAINT sale_exchange_payments_charged_check CHECK (((base_amount IS NULL) OR (amount = (base_amount + surcharge_amount))))
);


--
-- Name: sale_exchanges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sale_exchanges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    sale_item_id uuid NOT NULL,
    original_variant_id uuid NOT NULL,
    new_variant_id uuid NOT NULL,
    session_id uuid NOT NULL,
    cashier_id uuid NOT NULL,
    original_value numeric(12,2) NOT NULL,
    new_price numeric(12,2) NOT NULL,
    difference numeric(12,2) NOT NULL,
    amount_due numeric(12,2) NOT NULL,
    status text NOT NULL,
    message text NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    charged_amount numeric(12,2),
    surcharge_amount numeric(12,2) DEFAULT 0 NOT NULL,
    fee_amount numeric(12,2) DEFAULT 0 NOT NULL,
    CONSTRAINT sale_exchanges_amount_due_check CHECK ((amount_due >= (0)::numeric)),
    CONSTRAINT sale_exchanges_charged_check CHECK (((charged_amount IS NULL) OR (charged_amount = (amount_due + surcharge_amount)))),
    CONSTRAINT sale_exchanges_check CHECK ((original_variant_id <> new_variant_id)),
    CONSTRAINT sale_exchanges_check1 CHECK ((difference = (new_price - original_value))),
    CONSTRAINT sale_exchanges_check2 CHECK ((amount_due = GREATEST(difference, (0)::numeric))),
    CONSTRAINT sale_exchanges_new_price_check CHECK ((new_price >= (0)::numeric)),
    CONSTRAINT sale_exchanges_original_value_check CHECK ((original_value >= (0)::numeric)),
    CONSTRAINT sale_exchanges_status_check CHECK ((status = ANY (ARRAY['same'::text, 'more'::text, 'less'::text])))
);


--
-- Name: sale_item_costs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sale_item_costs (
    sale_item_id uuid NOT NULL,
    business_id uuid NOT NULL,
    unit_cost numeric(12,2) NOT NULL,
    cost_known boolean NOT NULL,
    CONSTRAINT sale_item_costs_unit_cost_check CHECK ((unit_cost >= (0)::numeric))
);


--
-- Name: sale_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sale_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    sale_id uuid NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    variant_id uuid,
    description text NOT NULL,
    quantity integer NOT NULL,
    unit_price numeric(12,2) NOT NULL,
    discount numeric(12,2) DEFAULT 0 NOT NULL,
    line_total numeric(12,2) NOT NULL,
    CONSTRAINT sale_items_check CHECK ((line_total = round((((quantity)::numeric * unit_price) - discount), 2))),
    CONSTRAINT sale_items_description_check CHECK (((length(description) >= 1) AND (length(description) <= 200))),
    CONSTRAINT sale_items_discount_check CHECK ((discount >= (0)::numeric)),
    CONSTRAINT sale_items_line_total_check CHECK ((line_total >= (0)::numeric)),
    CONSTRAINT sale_items_quantity_check CHECK (((quantity >= 1) AND (quantity <= 100000))),
    CONSTRAINT sale_items_unit_price_check CHECK ((unit_price >= (0)::numeric))
);


--
-- Name: sale_payments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sale_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    sale_id uuid NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    payment_method_id uuid NOT NULL,
    amount numeric(12,2) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT sale_payments_amount_check CHECK ((amount > (0)::numeric))
);


--
-- Name: sale_return_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sale_return_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    return_id uuid NOT NULL,
    sale_item_id uuid NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    quantity integer NOT NULL,
    amount numeric(12,2) NOT NULL,
    CONSTRAINT sale_return_items_amount_check CHECK ((amount >= (0)::numeric)),
    CONSTRAINT sale_return_items_quantity_check CHECK ((quantity > 0))
);


--
-- Name: sale_returns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sale_returns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    sale_id uuid NOT NULL,
    kind text NOT NULL,
    reason text NOT NULL,
    total_value numeric(12,2) NOT NULL,
    credit_reduction numeric(12,2) DEFAULT 0 NOT NULL,
    refund_amount numeric(12,2) DEFAULT 0 NOT NULL,
    refund_method_id uuid,
    session_id uuid,
    idempotency_key uuid,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT sale_returns_check CHECK (((credit_reduction + refund_amount) = total_value)),
    CONSTRAINT sale_returns_check1 CHECK (((refund_amount = (0)::numeric) OR ((refund_method_id IS NOT NULL) AND (session_id IS NOT NULL)))),
    CONSTRAINT sale_returns_credit_reduction_check CHECK ((credit_reduction >= (0)::numeric)),
    CONSTRAINT sale_returns_kind_check CHECK ((kind = ANY (ARRAY['cancel'::text, 'return'::text]))),
    CONSTRAINT sale_returns_reason_check CHECK (((length(TRIM(BOTH FROM reason)) >= 3) AND (length(TRIM(BOTH FROM reason)) <= 300))),
    CONSTRAINT sale_returns_refund_amount_check CHECK ((refund_amount >= (0)::numeric)),
    CONSTRAINT sale_returns_total_value_check CHECK ((total_value >= (0)::numeric))
);


--
-- Name: sales; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sales (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    branch_id uuid NOT NULL,
    session_id uuid,
    cashier_id uuid NOT NULL,
    customer_id uuid,
    ticket_no integer NOT NULL,
    kind text NOT NULL,
    status text DEFAULT 'completed'::text NOT NULL,
    subtotal numeric(12,2) NOT NULL,
    discount numeric(12,2) DEFAULT 0 NOT NULL,
    total numeric(12,2) NOT NULL,
    paid_amount numeric(12,2) NOT NULL,
    credit_amount numeric(12,2) NOT NULL,
    note text DEFAULT ''::text NOT NULL,
    idempotency_key uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    received_amount numeric,
    change_amount numeric,
    surcharge_amount numeric DEFAULT 0 NOT NULL,
    fee_amount numeric DEFAULT 0 NOT NULL,
    CONSTRAINT sales_check CHECK ((total = ((subtotal - discount) + surcharge_amount))),
    CONSTRAINT sales_check1 CHECK (((paid_amount + credit_amount) = total)),
    CONSTRAINT sales_check2 CHECK (((credit_amount = (0)::numeric) OR (customer_id IS NOT NULL))),
    CONSTRAINT sales_credit_amount_check CHECK ((credit_amount >= (0)::numeric)),
    CONSTRAINT sales_discount_check CHECK ((discount >= (0)::numeric)),
    CONSTRAINT sales_kind_check CHECK ((kind = ANY (ARRAY['normal'::text, 'quick'::text]))),
    CONSTRAINT sales_note_check CHECK ((length(note) <= 300)),
    CONSTRAINT sales_paid_amount_check CHECK ((paid_amount >= (0)::numeric)),
    CONSTRAINT sales_status_check CHECK ((status = ANY (ARRAY['completed'::text, 'cancelled'::text]))),
    CONSTRAINT sales_subtotal_check CHECK ((subtotal >= (0)::numeric)),
    CONSTRAINT sales_total_check CHECK ((total > (0)::numeric))
);


--
-- Name: stock_levels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.stock_levels (
    branch_id uuid NOT NULL,
    variant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    quantity integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: suppliers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.suppliers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    business_id uuid NOT NULL,
    name text NOT NULL,
    phone text DEFAULT ''::text NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT suppliers_name_check CHECK (((length(TRIM(BOTH FROM name)) >= 1) AND (length(TRIM(BOTH FROM name)) <= 120))),
    CONSTRAINT suppliers_notes_check CHECK ((length(notes) <= 300)),
    CONSTRAINT suppliers_phone_check CHECK ((length(phone) <= 30))
);


--
-- Name: v_credits_paid; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_credits_paid WITH (security_invoker='true') AS
 SELECT cr.id AS credit_id,
    cr.business_id,
    cr.branch_id,
    cr.customer_id,
    c.name AS customer_name,
    c.phone,
    sa.ticket_no,
    cr.original_amount,
    cr.balance,
    cr.created_at
   FROM ((public.credits cr
     LEFT JOIN public.customers c ON ((c.id = cr.customer_id)))
     LEFT JOIN public.sales sa ON ((sa.id = cr.sale_id)))
  WHERE (cr.status = 'paid'::text);


--
-- Name: v_credits_pending; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_credits_pending WITH (security_invoker='true') AS
 SELECT cr.id AS credit_id,
    cr.business_id,
    cr.branch_id,
    cr.customer_id,
    c.name AS customer_name,
    c.phone,
    sa.ticket_no,
    cr.original_amount,
    cr.balance,
    cr.created_at
   FROM ((public.credits cr
     LEFT JOIN public.customers c ON ((c.id = cr.customer_id)))
     LEFT JOIN public.sales sa ON ((sa.id = cr.sale_id)))
  WHERE (cr.status = 'open'::text);


--
-- Name: v_low_stock; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_low_stock WITH (security_invoker='true') AS
 SELECT s.business_id,
    s.branch_id,
    s.variant_id,
    p.name AS product_name,
    v.sku,
    v.size,
    v.color,
    s.quantity,
    v.min_stock
   FROM ((public.stock_levels s
     JOIN public.product_variants v ON ((v.id = s.variant_id)))
     JOIN public.products p ON ((p.id = v.product_id)))
  WHERE (v.is_active AND (s.quantity <= v.min_stock));


--
-- Name: v_top_products; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.v_top_products WITH (security_invoker='true') AS
 SELECT business_id,
    branch_id,
    variant_id,
    max(description) AS description,
    sum(quantity) AS qty_sold,
    sum(line_total) AS revenue
   FROM public.sale_items i
  WHERE (variant_id IS NOT NULL)
  GROUP BY business_id, branch_id, variant_id;


--
-- Name: variant_costs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.variant_costs (
    variant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    cost_price numeric(12,2) NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT variant_costs_cost_price_check CHECK ((cost_price >= (0)::numeric))
);


--
-- Name: assignments assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_pkey PRIMARY KEY (id);


--
-- Name: assignments assignments_user_id_branch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_user_id_branch_id_key UNIQUE (user_id, branch_id);


--
-- Name: audit_log audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.audit_log
    ADD CONSTRAINT audit_log_pkey PRIMARY KEY (id);


--
-- Name: branch_counters branch_counters_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.branch_counters
    ADD CONSTRAINT branch_counters_pkey PRIMARY KEY (branch_id);


--
-- Name: branches branches_business_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.branches
    ADD CONSTRAINT branches_business_id_name_key UNIQUE (business_id, name);


--
-- Name: branches branches_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.branches
    ADD CONSTRAINT branches_id_business_id_key UNIQUE (id, business_id);


--
-- Name: branches branches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.branches
    ADD CONSTRAINT branches_pkey PRIMARY KEY (id);


--
-- Name: business_payment_info business_payment_info_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_payment_info
    ADD CONSTRAINT business_payment_info_pkey PRIMARY KEY (business_id);


--
-- Name: businesses businesses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.businesses
    ADD CONSTRAINT businesses_pkey PRIMARY KEY (id);


--
-- Name: businesses businesses_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.businesses
    ADD CONSTRAINT businesses_slug_key UNIQUE (slug);


--
-- Name: cash_movements cash_movements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_movements
    ADD CONSTRAINT cash_movements_pkey PRIMARY KEY (id);


--
-- Name: cash_sessions cash_sessions_id_branch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_sessions
    ADD CONSTRAINT cash_sessions_id_branch_id_key UNIQUE (id, branch_id);


--
-- Name: cash_sessions cash_sessions_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_sessions
    ADD CONSTRAINT cash_sessions_id_business_id_key UNIQUE (id, business_id);


--
-- Name: cash_sessions cash_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_sessions
    ADD CONSTRAINT cash_sessions_pkey PRIMARY KEY (id);


--
-- Name: categories categories_business_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_business_id_name_key UNIQUE (business_id, name);


--
-- Name: categories categories_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_id_business_id_key UNIQUE (id, business_id);


--
-- Name: categories categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_pkey PRIMARY KEY (id);


--
-- Name: checador_bases checador_bases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_bases
    ADD CONSTRAINT checador_bases_pkey PRIMARY KEY (id);


--
-- Name: checador_checkins checador_checkins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_checkins
    ADD CONSTRAINT checador_checkins_pkey PRIMARY KEY (id);


--
-- Name: checador_checkins checador_checkins_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_checkins
    ADD CONSTRAINT checador_checkins_unique UNIQUE (role_id, item_id, checkpoint_id, round_index);


--
-- Name: checador_checkpoint_times checador_checkpoint_times_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_checkpoint_times
    ADD CONSTRAINT checador_checkpoint_times_pkey PRIMARY KEY (id);


--
-- Name: checador_checkpoint_times checador_checkpoint_times_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_checkpoint_times
    ADD CONSTRAINT checador_checkpoint_times_unique UNIQUE (checkpoint_id, band_start);


--
-- Name: checador_checkpoints checador_checkpoints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_checkpoints
    ADD CONSTRAINT checador_checkpoints_pkey PRIMARY KEY (id);


--
-- Name: checador_departures checador_departures_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_departures
    ADD CONSTRAINT checador_departures_pkey PRIMARY KEY (id);


--
-- Name: checador_departures checador_departures_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_departures
    ADD CONSTRAINT checador_departures_unique UNIQUE (item_id, round_index);


--
-- Name: checador_driver_changes checador_driver_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_driver_changes
    ADD CONSTRAINT checador_driver_changes_pkey PRIMARY KEY (id);


--
-- Name: checador_drivers checador_drivers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_drivers
    ADD CONSTRAINT checador_drivers_pkey PRIMARY KEY (id);


--
-- Name: checador_permits checador_permits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_permits
    ADD CONSTRAINT checador_permits_pkey PRIMARY KEY (id);


--
-- Name: checador_positions checador_positions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_positions
    ADD CONSTRAINT checador_positions_pkey PRIMARY KEY (id);


--
-- Name: checador_report_entries checador_report_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_report_entries
    ADD CONSTRAINT checador_report_entries_pkey PRIMARY KEY (id);


--
-- Name: checador_role_items checador_role_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_items
    ADD CONSTRAINT checador_role_items_pkey PRIMARY KEY (id);


--
-- Name: checador_role_rounds checador_role_rounds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_rounds
    ADD CONSTRAINT checador_role_rounds_pkey PRIMARY KEY (id);


--
-- Name: checador_role_rounds checador_role_rounds_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_rounds
    ADD CONSTRAINT checador_role_rounds_unique UNIQUE (item_id, round_index);


--
-- Name: checador_role_templates checador_role_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_templates
    ADD CONSTRAINT checador_role_templates_pkey PRIMARY KEY (id);


--
-- Name: checador_role_templates checador_role_templates_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_templates
    ADD CONSTRAINT checador_role_templates_unique UNIQUE (user_id, route_id);


--
-- Name: checador_roles checador_roles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_roles
    ADD CONSTRAINT checador_roles_pkey PRIMARY KEY (id);


--
-- Name: checador_roles checador_roles_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_roles
    ADD CONSTRAINT checador_roles_unique UNIQUE (user_id, route_id, work_date);


--
-- Name: checador_route_access checador_route_access_pk; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_route_access
    ADD CONSTRAINT checador_route_access_pk PRIMARY KEY (user_id, route_id);


--
-- Name: checador_route_paths checador_route_paths_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_route_paths
    ADD CONSTRAINT checador_route_paths_pkey PRIMARY KEY (id);


--
-- Name: checador_route_paths checador_route_paths_route_order_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_route_paths
    ADD CONSTRAINT checador_route_paths_route_order_unique UNIQUE (route_id, order_index);


--
-- Name: checador_routes checador_routes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_routes
    ADD CONSTRAINT checador_routes_pkey PRIMARY KEY (id);


--
-- Name: checador_units checador_units_number_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_units
    ADD CONSTRAINT checador_units_number_unique UNIQUE (user_id, unit_number);


--
-- Name: checador_units checador_units_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_units
    ADD CONSTRAINT checador_units_pkey PRIMARY KEY (id);


--
-- Name: checador_users checador_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_users
    ADD CONSTRAINT checador_users_pkey PRIMARY KEY (user_id);


--
-- Name: checador_workshops checador_workshops_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_workshops
    ADD CONSTRAINT checador_workshops_pkey PRIMARY KEY (id);


--
-- Name: coupons coupons_business_id_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupons
    ADD CONSTRAINT coupons_business_id_code_key UNIQUE (business_id, code);


--
-- Name: coupons coupons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupons
    ADD CONSTRAINT coupons_pkey PRIMARY KEY (id);


--
-- Name: credit_payments credit_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_payments
    ADD CONSTRAINT credit_payments_pkey PRIMARY KEY (id);


--
-- Name: credits credits_id_branch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credits
    ADD CONSTRAINT credits_id_branch_id_key UNIQUE (id, branch_id);


--
-- Name: credits credits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credits
    ADD CONSTRAINT credits_pkey PRIMARY KEY (id);


--
-- Name: credits credits_sale_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credits
    ADD CONSTRAINT credits_sale_id_key UNIQUE (sale_id);


--
-- Name: customers customers_id_branch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_id_branch_id_key UNIQUE (id, branch_id);


--
-- Name: customers customers_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_id_business_id_key UNIQUE (id, business_id);


--
-- Name: customers customers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_pkey PRIMARY KEY (id);


--
-- Name: delivery_zones delivery_zones_business_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_zones
    ADD CONSTRAINT delivery_zones_business_id_name_key UNIQUE (business_id, name);


--
-- Name: delivery_zones delivery_zones_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_zones
    ADD CONSTRAINT delivery_zones_pkey PRIMARY KEY (id);


--
-- Name: employee_devices employee_devices_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employee_devices
    ADD CONSTRAINT employee_devices_pkey PRIMARY KEY (id);


--
-- Name: employee_pins employee_pins_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employee_pins
    ADD CONSTRAINT employee_pins_pkey PRIMARY KEY (user_id);


--
-- Name: error_reports error_reports_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.error_reports
    ADD CONSTRAINT error_reports_pkey PRIMARY KEY (id);


--
-- Name: exchange_costs exchange_costs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exchange_costs
    ADD CONSTRAINT exchange_costs_pkey PRIMARY KEY (exchange_id);


--
-- Name: expenses expenses_cash_movement_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_cash_movement_id_key UNIQUE (cash_movement_id);


--
-- Name: expenses expenses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_pkey PRIMARY KEY (id);


--
-- Name: finance_accounts finance_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_accounts
    ADD CONSTRAINT finance_accounts_pkey PRIMARY KEY (id);


--
-- Name: finance_budgets finance_budgets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_budgets
    ADD CONSTRAINT finance_budgets_pkey PRIMARY KEY (id);


--
-- Name: finance_categories finance_categories_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_categories
    ADD CONSTRAINT finance_categories_pkey PRIMARY KEY (id);


--
-- Name: finance_credit_cards finance_credit_cards_account_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_credit_cards
    ADD CONSTRAINT finance_credit_cards_account_id_key UNIQUE (account_id);


--
-- Name: finance_credit_cards finance_credit_cards_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_credit_cards
    ADD CONSTRAINT finance_credit_cards_pkey PRIMARY KEY (id);


--
-- Name: finance_debt_payments finance_debt_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_debt_payments
    ADD CONSTRAINT finance_debt_payments_pkey PRIMARY KEY (id);


--
-- Name: finance_debts finance_debts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_debts
    ADD CONSTRAINT finance_debts_pkey PRIMARY KEY (id);


--
-- Name: finance_entries finance_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_entries
    ADD CONSTRAINT finance_entries_pkey PRIMARY KEY (id);


--
-- Name: finance_exchange_rates finance_exchange_rates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_exchange_rates
    ADD CONSTRAINT finance_exchange_rates_pkey PRIMARY KEY (id);


--
-- Name: finance_household_members finance_household_members_household_id_invited_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_household_members
    ADD CONSTRAINT finance_household_members_household_id_invited_email_key UNIQUE (household_id, invited_email);


--
-- Name: finance_household_members finance_household_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_household_members
    ADD CONSTRAINT finance_household_members_pkey PRIMARY KEY (id);


--
-- Name: finance_households finance_households_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_households
    ADD CONSTRAINT finance_households_pkey PRIMARY KEY (id);


--
-- Name: finance_import_batches finance_import_batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_import_batches
    ADD CONSTRAINT finance_import_batches_pkey PRIMARY KEY (id);


--
-- Name: finance_installments finance_installments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_installments
    ADD CONSTRAINT finance_installments_pkey PRIMARY KEY (id);


--
-- Name: finance_loan_payments finance_loan_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_loan_payments
    ADD CONSTRAINT finance_loan_payments_pkey PRIMARY KEY (id);


--
-- Name: finance_loans finance_loans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_loans
    ADD CONSTRAINT finance_loans_pkey PRIMARY KEY (id);


--
-- Name: finance_payees finance_payees_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_payees
    ADD CONSTRAINT finance_payees_pkey PRIMARY KEY (id);


--
-- Name: finance_recurring_rules finance_recurring_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_recurring_rules
    ADD CONSTRAINT finance_recurring_rules_pkey PRIMARY KEY (id);


--
-- Name: finance_savings_goals finance_savings_goals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_savings_goals
    ADD CONSTRAINT finance_savings_goals_pkey PRIMARY KEY (id);


--
-- Name: finance_tags finance_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_tags
    ADD CONSTRAINT finance_tags_pkey PRIMARY KEY (id);


--
-- Name: finance_transaction_splits finance_transaction_splits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transaction_splits
    ADD CONSTRAINT finance_transaction_splits_pkey PRIMARY KEY (id);


--
-- Name: finance_transaction_tags finance_transaction_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transaction_tags
    ADD CONSTRAINT finance_transaction_tags_pkey PRIMARY KEY (transaction_id, tag_id);


--
-- Name: finance_transactions finance_transactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transactions
    ADD CONSTRAINT finance_transactions_pkey PRIMARY KEY (id);


--
-- Name: finance_trips finance_trips_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_trips
    ADD CONSTRAINT finance_trips_pkey PRIMARY KEY (id);


--
-- Name: finance_user_settings finance_user_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_user_settings
    ADD CONSTRAINT finance_user_settings_pkey PRIMARY KEY (id);


--
-- Name: finance_user_settings finance_user_settings_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_user_settings
    ADD CONSTRAINT finance_user_settings_user_id_key UNIQUE (user_id);


--
-- Name: inventory_movements inventory_movements_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_movements
    ADD CONSTRAINT inventory_movements_pkey PRIMARY KEY (id);


--
-- Name: inventory_transfers inventory_transfers_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transfers
    ADD CONSTRAINT inventory_transfers_id_business_id_key UNIQUE (id, business_id);


--
-- Name: inventory_transfers inventory_transfers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transfers
    ADD CONSTRAINT inventory_transfers_pkey PRIMARY KEY (id);


--
-- Name: online_order_items online_order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.online_order_items
    ADD CONSTRAINT online_order_items_pkey PRIMARY KEY (id);


--
-- Name: online_order_payments online_order_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.online_order_payments
    ADD CONSTRAINT online_order_payments_pkey PRIMARY KEY (id);


--
-- Name: online_orders online_orders_business_id_folio_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.online_orders
    ADD CONSTRAINT online_orders_business_id_folio_key UNIQUE (business_id, folio);


--
-- Name: online_orders online_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.online_orders
    ADD CONSTRAINT online_orders_pkey PRIMARY KEY (id);


--
-- Name: payment_methods payment_methods_business_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_methods
    ADD CONSTRAINT payment_methods_business_id_name_key UNIQUE (business_id, name);


--
-- Name: payment_methods payment_methods_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_methods
    ADD CONSTRAINT payment_methods_id_business_id_key UNIQUE (id, business_id);


--
-- Name: payment_methods payment_methods_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_methods
    ADD CONSTRAINT payment_methods_pkey PRIMARY KEY (id);


--
-- Name: product_variants product_variants_business_id_sku_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_variants
    ADD CONSTRAINT product_variants_business_id_sku_key UNIQUE (business_id, sku);


--
-- Name: product_variants product_variants_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_variants
    ADD CONSTRAINT product_variants_id_business_id_key UNIQUE (id, business_id);


--
-- Name: product_variants product_variants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_variants
    ADD CONSTRAINT product_variants_pkey PRIMARY KEY (id);


--
-- Name: products products_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_id_business_id_key UNIQUE (id, business_id);


--
-- Name: products products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: purchase_items purchase_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_items
    ADD CONSTRAINT purchase_items_pkey PRIMARY KEY (id);


--
-- Name: purchases purchases_id_branch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchases
    ADD CONSTRAINT purchases_id_branch_id_key UNIQUE (id, branch_id);


--
-- Name: purchases purchases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchases
    ADD CONSTRAINT purchases_pkey PRIMARY KEY (id);


--
-- Name: quiniela_matches quiniela_matches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_matches
    ADD CONSTRAINT quiniela_matches_pkey PRIMARY KEY (id);


--
-- Name: quiniela_matches quiniela_matches_round_id_position_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_matches
    ADD CONSTRAINT quiniela_matches_round_id_position_key UNIQUE (round_id, "position");


--
-- Name: quiniela_participants quiniela_participants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_participants
    ADD CONSTRAINT quiniela_participants_pkey PRIMARY KEY (id);


--
-- Name: quiniela_participants quiniela_participants_round_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_participants
    ADD CONSTRAINT quiniela_participants_round_id_name_key UNIQUE (round_id, name);


--
-- Name: quiniela_picks quiniela_picks_participant_id_match_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_picks
    ADD CONSTRAINT quiniela_picks_participant_id_match_id_key UNIQUE (participant_id, match_id);


--
-- Name: quiniela_picks quiniela_picks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_picks
    ADD CONSTRAINT quiniela_picks_pkey PRIMARY KEY (id);


--
-- Name: quiniela_publications quiniela_publications_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_publications
    ADD CONSTRAINT quiniela_publications_pkey PRIMARY KEY (id);


--
-- Name: quiniela_push_subscriptions quiniela_push_subscriptions_endpoint_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_push_subscriptions
    ADD CONSTRAINT quiniela_push_subscriptions_endpoint_key UNIQUE (endpoint);


--
-- Name: quiniela_push_subscriptions quiniela_push_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_push_subscriptions
    ADD CONSTRAINT quiniela_push_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: quiniela_push_tokens quiniela_push_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_push_tokens
    ADD CONSTRAINT quiniela_push_tokens_pkey PRIMARY KEY (id);


--
-- Name: quiniela_push_tokens quiniela_push_tokens_token_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_push_tokens
    ADD CONSTRAINT quiniela_push_tokens_token_key UNIQUE (token);


--
-- Name: quiniela_rounds quiniela_rounds_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_rounds
    ADD CONSTRAINT quiniela_rounds_code_key UNIQUE (code);


--
-- Name: quiniela_rounds quiniela_rounds_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_rounds
    ADD CONSTRAINT quiniela_rounds_pkey PRIMARY KEY (id);


--
-- Name: sale_exchange_payments sale_exchange_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchange_payments
    ADD CONSTRAINT sale_exchange_payments_pkey PRIMARY KEY (id);


--
-- Name: sale_exchanges sale_exchanges_id_branch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchanges
    ADD CONSTRAINT sale_exchanges_id_branch_id_key UNIQUE (id, branch_id);


--
-- Name: sale_exchanges sale_exchanges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchanges
    ADD CONSTRAINT sale_exchanges_pkey PRIMARY KEY (id);


--
-- Name: sale_item_costs sale_item_costs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_item_costs
    ADD CONSTRAINT sale_item_costs_pkey PRIMARY KEY (sale_item_id);


--
-- Name: sale_items sale_items_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_items
    ADD CONSTRAINT sale_items_id_business_id_key UNIQUE (id, business_id);


--
-- Name: sale_items sale_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_items
    ADD CONSTRAINT sale_items_pkey PRIMARY KEY (id);


--
-- Name: sale_payments sale_payments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_payments
    ADD CONSTRAINT sale_payments_pkey PRIMARY KEY (id);


--
-- Name: sale_return_items sale_return_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_return_items
    ADD CONSTRAINT sale_return_items_pkey PRIMARY KEY (id);


--
-- Name: sale_return_items sale_return_items_return_id_sale_item_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_return_items
    ADD CONSTRAINT sale_return_items_return_id_sale_item_id_key UNIQUE (return_id, sale_item_id);


--
-- Name: sale_returns sale_returns_id_branch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_returns
    ADD CONSTRAINT sale_returns_id_branch_id_key UNIQUE (id, branch_id);


--
-- Name: sale_returns sale_returns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_returns
    ADD CONSTRAINT sale_returns_pkey PRIMARY KEY (id);


--
-- Name: sales sales_branch_id_ticket_no_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_branch_id_ticket_no_key UNIQUE (branch_id, ticket_no);


--
-- Name: sales sales_id_branch_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_id_branch_id_key UNIQUE (id, branch_id);


--
-- Name: sales sales_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_id_business_id_key UNIQUE (id, business_id);


--
-- Name: sales sales_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_pkey PRIMARY KEY (id);


--
-- Name: stock_levels stock_levels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_levels
    ADD CONSTRAINT stock_levels_pkey PRIMARY KEY (branch_id, variant_id);


--
-- Name: suppliers suppliers_business_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.suppliers
    ADD CONSTRAINT suppliers_business_id_name_key UNIQUE (business_id, name);


--
-- Name: suppliers suppliers_id_business_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.suppliers
    ADD CONSTRAINT suppliers_id_business_id_key UNIQUE (id, business_id);


--
-- Name: suppliers suppliers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.suppliers
    ADD CONSTRAINT suppliers_pkey PRIMARY KEY (id);


--
-- Name: variant_costs variant_costs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.variant_costs
    ADD CONSTRAINT variant_costs_pkey PRIMARY KEY (variant_id);


--
-- Name: assignments_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assignments_branch_idx ON public.assignments USING btree (branch_id);


--
-- Name: assignments_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assignments_business_idx ON public.assignments USING btree (business_id);


--
-- Name: assignments_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assignments_created_by_idx ON public.assignments USING btree (created_by);


--
-- Name: assignments_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX assignments_user_idx ON public.assignments USING btree (user_id) WHERE is_active;


--
-- Name: audit_log_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_at_idx ON public.audit_log USING btree (at DESC);


--
-- Name: audit_log_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_business_idx ON public.audit_log USING btree (business_id, at DESC);


--
-- Name: audit_log_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX audit_log_user_idx ON public.audit_log USING btree (user_id);


--
-- Name: branches_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX branches_business_idx ON public.branches USING btree (business_id);


--
-- Name: cash_movements_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cash_movements_branch_idx ON public.cash_movements USING btree (branch_id);


--
-- Name: cash_movements_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cash_movements_business_idx ON public.cash_movements USING btree (business_id);


--
-- Name: cash_movements_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cash_movements_key_uq ON public.cash_movements USING btree (created_by, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: cash_movements_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cash_movements_session_idx ON public.cash_movements USING btree (session_id);


--
-- Name: cash_sessions_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cash_sessions_branch_idx ON public.cash_sessions USING btree (branch_id, opened_at DESC);


--
-- Name: cash_sessions_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cash_sessions_business_idx ON public.cash_sessions USING btree (business_id);


--
-- Name: cash_sessions_closed_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cash_sessions_closed_by_idx ON public.cash_sessions USING btree (closed_by);


--
-- Name: cash_sessions_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cash_sessions_key_uq ON public.cash_sessions USING btree (cashier_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: cash_sessions_one_open; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cash_sessions_one_open ON public.cash_sessions USING btree (cashier_id, branch_id) WHERE (status = 'open'::text);


--
-- Name: checador_bases_route_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_bases_route_idx ON public.checador_bases USING btree (route_id);


--
-- Name: checador_checkins_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_checkins_item_idx ON public.checador_checkins USING btree (item_id, round_index);


--
-- Name: checador_checkins_role_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_checkins_role_idx ON public.checador_checkins USING btree (role_id, expected_at);


--
-- Name: checador_checkpoint_times_checkpoint_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_checkpoint_times_checkpoint_idx ON public.checador_checkpoint_times USING btree (checkpoint_id, band_start);


--
-- Name: checador_checkpoints_route_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_checkpoints_route_idx ON public.checador_checkpoints USING btree (route_id, order_index);


--
-- Name: checador_departures_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_departures_item_idx ON public.checador_departures USING btree (item_id);


--
-- Name: checador_permits_unit_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_permits_unit_idx ON public.checador_permits USING btree (unit_id, expires_at);


--
-- Name: checador_positions_unit_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_positions_unit_idx ON public.checador_positions USING btree (unit_id, recorded_at DESC);


--
-- Name: checador_report_entries_route_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_report_entries_route_date_idx ON public.checador_report_entries USING btree (route_id, work_date);


--
-- Name: checador_role_items_role_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_role_items_role_idx ON public.checador_role_items USING btree (role_id, order_index);


--
-- Name: checador_role_rounds_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_role_rounds_item_idx ON public.checador_role_rounds USING btree (item_id, round_index);


--
-- Name: checador_roles_user_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_roles_user_date_idx ON public.checador_roles USING btree (user_id, work_date);


--
-- Name: checador_route_access_route_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_route_access_route_idx ON public.checador_route_access USING btree (route_id, user_id);


--
-- Name: checador_route_paths_route_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_route_paths_route_idx ON public.checador_route_paths USING btree (route_id, order_index);


--
-- Name: checador_units_driver_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_units_driver_idx ON public.checador_units USING btree (driver_id);


--
-- Name: checador_units_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_units_user_idx ON public.checador_units USING btree (user_id);


--
-- Name: checador_workshops_unit_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checador_workshops_unit_idx ON public.checador_workshops USING btree (unit_id, work_date DESC);


--
-- Name: coupons_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX coupons_business_idx ON public.coupons USING btree (business_id, is_active, code);


--
-- Name: credit_payments_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credit_payments_branch_idx ON public.credit_payments USING btree (branch_id);


--
-- Name: credit_payments_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credit_payments_business_idx ON public.credit_payments USING btree (business_id);


--
-- Name: credit_payments_cashier_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credit_payments_cashier_idx ON public.credit_payments USING btree (cashier_id);


--
-- Name: credit_payments_credit_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credit_payments_credit_idx ON public.credit_payments USING btree (credit_id);


--
-- Name: credit_payments_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX credit_payments_key_uq ON public.credit_payments USING btree (cashier_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: credit_payments_method_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credit_payments_method_idx ON public.credit_payments USING btree (payment_method_id, business_id);


--
-- Name: credit_payments_sale_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credit_payments_sale_idx ON public.credit_payments USING btree (sale_id);


--
-- Name: credit_payments_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credit_payments_session_idx ON public.credit_payments USING btree (session_id);


--
-- Name: credits_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credits_branch_idx ON public.credits USING btree (branch_id);


--
-- Name: credits_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credits_business_idx ON public.credits USING btree (business_id);


--
-- Name: credits_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX credits_customer_idx ON public.credits USING btree (customer_id);


--
-- Name: customers_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_branch_idx ON public.customers USING btree (branch_id);


--
-- Name: customers_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX customers_business_idx ON public.customers USING btree (business_id);


--
-- Name: delivery_zones_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX delivery_zones_business_idx ON public.delivery_zones USING btree (business_id, is_active, sort_order, name);


--
-- Name: employee_devices_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX employee_devices_user_idx ON public.employee_devices USING btree (user_id);


--
-- Name: employee_pins_updated_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX employee_pins_updated_by_idx ON public.employee_pins USING btree (updated_by);


--
-- Name: exchange_costs_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX exchange_costs_business_idx ON public.exchange_costs USING btree (business_id);


--
-- Name: expenses_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX expenses_branch_idx ON public.expenses USING btree (branch_id, expense_date DESC);


--
-- Name: expenses_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX expenses_business_idx ON public.expenses USING btree (business_id);


--
-- Name: expenses_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX expenses_key_uq ON public.expenses USING btree (created_by, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: expenses_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX expenses_session_idx ON public.expenses USING btree (session_id, branch_id);


--
-- Name: finance_accounts_user_type_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_accounts_user_type_idx ON public.finance_accounts USING btree (user_id, type);


--
-- Name: finance_budgets_user_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_budgets_user_category_idx ON public.finance_budgets USING btree (user_id, category_id);


--
-- Name: finance_categories_user_kind_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX finance_categories_user_kind_name_idx ON public.finance_categories USING btree (user_id, kind, lower(name));


--
-- Name: finance_credit_cards_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_credit_cards_user_idx ON public.finance_credit_cards USING btree (user_id);


--
-- Name: finance_debt_payments_debt_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_debt_payments_debt_idx ON public.finance_debt_payments USING btree (debt_id);


--
-- Name: finance_debts_user_direction_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_debts_user_direction_idx ON public.finance_debts USING btree (user_id, direction);


--
-- Name: finance_debts_user_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_debts_user_due_idx ON public.finance_debts USING btree (user_id, due_date);


--
-- Name: finance_entries_user_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_entries_user_date_idx ON public.finance_entries USING btree (user_id, entry_date DESC);


--
-- Name: finance_entries_user_scope_kind_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_entries_user_scope_kind_idx ON public.finance_entries USING btree (user_id, scope, kind);


--
-- Name: finance_exchange_rates_currency_date_desc_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_exchange_rates_currency_date_desc_idx ON public.finance_exchange_rates USING btree (currency, rate_date DESC);


--
-- Name: finance_exchange_rates_currency_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX finance_exchange_rates_currency_date_idx ON public.finance_exchange_rates USING btree (currency, rate_date);


--
-- Name: finance_household_members_email_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_household_members_email_idx ON public.finance_household_members USING btree (invited_email);


--
-- Name: finance_household_members_household_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_household_members_household_idx ON public.finance_household_members USING btree (household_id);


--
-- Name: finance_import_batches_user_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_import_batches_user_date_idx ON public.finance_import_batches USING btree (user_id, imported_at DESC);


--
-- Name: finance_installments_user_transaction_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_installments_user_transaction_idx ON public.finance_installments USING btree (user_id, transaction_id);


--
-- Name: finance_loan_payments_loan_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_loan_payments_loan_idx ON public.finance_loan_payments USING btree (loan_id);


--
-- Name: finance_loans_user_direction_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_loans_user_direction_idx ON public.finance_loans USING btree (user_id, direction);


--
-- Name: finance_loans_user_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_loans_user_due_idx ON public.finance_loans USING btree (user_id, due_date);


--
-- Name: finance_payees_user_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX finance_payees_user_name_idx ON public.finance_payees USING btree (user_id, lower(name));


--
-- Name: finance_recurring_rules_user_next_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_recurring_rules_user_next_idx ON public.finance_recurring_rules USING btree (user_id, next_date);


--
-- Name: finance_savings_goals_user_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_savings_goals_user_created_idx ON public.finance_savings_goals USING btree (user_id, created_at DESC);


--
-- Name: finance_tags_user_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX finance_tags_user_name_idx ON public.finance_tags USING btree (user_id, lower(name));


--
-- Name: finance_transactions_deleted_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_transactions_deleted_idx ON public.finance_transactions USING btree (user_id, deleted_at) WHERE (deleted_at IS NOT NULL);


--
-- Name: finance_transactions_trip_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_transactions_trip_idx ON public.finance_transactions USING btree (trip_id);


--
-- Name: finance_transactions_user_account_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_transactions_user_account_idx ON public.finance_transactions USING btree (user_id, account_id);


--
-- Name: finance_transactions_user_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_transactions_user_category_idx ON public.finance_transactions USING btree (user_id, category_id);


--
-- Name: finance_transactions_user_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_transactions_user_date_idx ON public.finance_transactions USING btree (user_id, occurred_at DESC);


--
-- Name: finance_transactions_user_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_transactions_user_status_idx ON public.finance_transactions USING btree (user_id, status);


--
-- Name: finance_trips_user_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX finance_trips_user_idx ON public.finance_trips USING btree (user_id);


--
-- Name: idx_quiniela_matches_round; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_quiniela_matches_round ON public.quiniela_matches USING btree (round_id);


--
-- Name: idx_quiniela_participants_round; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_quiniela_participants_round ON public.quiniela_participants USING btree (round_id);


--
-- Name: idx_quiniela_picks_match; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_quiniela_picks_match ON public.quiniela_picks USING btree (match_id);


--
-- Name: idx_quiniela_picks_participant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_quiniela_picks_participant ON public.quiniela_picks USING btree (participant_id);


--
-- Name: idx_quiniela_publications_round; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_quiniela_publications_round ON public.quiniela_publications USING btree (round_id);


--
-- Name: inventory_movements_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_movements_branch_idx ON public.inventory_movements USING btree (branch_id, created_at DESC);


--
-- Name: inventory_movements_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_movements_business_idx ON public.inventory_movements USING btree (business_id);


--
-- Name: inventory_movements_created_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_movements_created_by_idx ON public.inventory_movements USING btree (created_by);


--
-- Name: inventory_movements_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX inventory_movements_key_uq ON public.inventory_movements USING btree (created_by, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: inventory_movements_transfer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_movements_transfer_idx ON public.inventory_movements USING btree (transfer_id);


--
-- Name: inventory_movements_variant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_movements_variant_idx ON public.inventory_movements USING btree (variant_id);


--
-- Name: inventory_transfers_from_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_transfers_from_idx ON public.inventory_transfers USING btree (from_branch_id);


--
-- Name: inventory_transfers_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX inventory_transfers_key_uq ON public.inventory_transfers USING btree (created_by, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: inventory_transfers_to_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_transfers_to_idx ON public.inventory_transfers USING btree (to_branch_id);


--
-- Name: inventory_transfers_variant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX inventory_transfers_variant_idx ON public.inventory_transfers USING btree (variant_id);


--
-- Name: online_order_items_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX online_order_items_order_idx ON public.online_order_items USING btree (order_id);


--
-- Name: online_order_payments_order_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX online_order_payments_order_idx ON public.online_order_payments USING btree (order_id);


--
-- Name: online_orders_business_status_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX online_orders_business_status_idx ON public.online_orders USING btree (business_id, status, created_at DESC);


--
-- Name: online_orders_phone_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX online_orders_phone_idx ON public.online_orders USING btree (business_id, customer_phone, status);


--
-- Name: products_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX products_business_idx ON public.products USING btree (business_id);


--
-- Name: products_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX products_category_idx ON public.products USING btree (category_id);


--
-- Name: profiles_single_owner; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX profiles_single_owner ON public.profiles USING btree (is_owner) WHERE is_owner;


--
-- Name: purchase_items_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX purchase_items_branch_idx ON public.purchase_items USING btree (branch_id);


--
-- Name: purchase_items_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX purchase_items_business_idx ON public.purchase_items USING btree (business_id);


--
-- Name: purchase_items_purchase_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX purchase_items_purchase_idx ON public.purchase_items USING btree (purchase_id);


--
-- Name: purchase_items_variant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX purchase_items_variant_idx ON public.purchase_items USING btree (variant_id, business_id);


--
-- Name: purchases_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX purchases_branch_idx ON public.purchases USING btree (branch_id, purchase_date DESC);


--
-- Name: purchases_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX purchases_business_idx ON public.purchases USING btree (business_id);


--
-- Name: purchases_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX purchases_key_uq ON public.purchases USING btree (created_by, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: purchases_supplier_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX purchases_supplier_idx ON public.purchases USING btree (supplier_id, business_id);


--
-- Name: quiniela_matches_round_espn_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX quiniela_matches_round_espn_idx ON public.quiniela_matches USING btree (round_id, espn_event_id);


--
-- Name: quiniela_participants_round_name_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX quiniela_participants_round_name_idx ON public.quiniela_participants USING btree (round_id, lower(btrim(name)));


--
-- Name: quiniela_push_subscriptions_participant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX quiniela_push_subscriptions_participant_idx ON public.quiniela_push_subscriptions USING btree (participant_id);


--
-- Name: sale_exchange_payments_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchange_payments_branch_idx ON public.sale_exchange_payments USING btree (branch_id);


--
-- Name: sale_exchange_payments_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchange_payments_business_idx ON public.sale_exchange_payments USING btree (business_id);


--
-- Name: sale_exchange_payments_exchange_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchange_payments_exchange_idx ON public.sale_exchange_payments USING btree (exchange_id, branch_id);


--
-- Name: sale_exchange_payments_method_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchange_payments_method_idx ON public.sale_exchange_payments USING btree (payment_method_id, business_id);


--
-- Name: sale_exchanges_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchanges_branch_idx ON public.sale_exchanges USING btree (branch_id, created_at DESC);


--
-- Name: sale_exchanges_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchanges_business_idx ON public.sale_exchanges USING btree (business_id);


--
-- Name: sale_exchanges_cashier_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchanges_cashier_idx ON public.sale_exchanges USING btree (cashier_id);


--
-- Name: sale_exchanges_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchanges_item_idx ON public.sale_exchanges USING btree (sale_item_id, business_id);


--
-- Name: sale_exchanges_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sale_exchanges_key_uq ON public.sale_exchanges USING btree (cashier_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: sale_exchanges_new_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchanges_new_idx ON public.sale_exchanges USING btree (new_variant_id, business_id);


--
-- Name: sale_exchanges_orig_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchanges_orig_idx ON public.sale_exchanges USING btree (original_variant_id, business_id);


--
-- Name: sale_exchanges_sale_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchanges_sale_idx ON public.sale_exchanges USING btree (sale_id, branch_id);


--
-- Name: sale_exchanges_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_exchanges_session_idx ON public.sale_exchanges USING btree (session_id, branch_id);


--
-- Name: sale_item_costs_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_item_costs_business_idx ON public.sale_item_costs USING btree (business_id);


--
-- Name: sale_items_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_items_branch_idx ON public.sale_items USING btree (branch_id);


--
-- Name: sale_items_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_items_business_idx ON public.sale_items USING btree (business_id);


--
-- Name: sale_items_sale_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_items_sale_idx ON public.sale_items USING btree (sale_id);


--
-- Name: sale_items_variant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_items_variant_idx ON public.sale_items USING btree (variant_id);


--
-- Name: sale_payments_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_payments_branch_idx ON public.sale_payments USING btree (branch_id);


--
-- Name: sale_payments_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_payments_business_idx ON public.sale_payments USING btree (business_id);


--
-- Name: sale_payments_method_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_payments_method_idx ON public.sale_payments USING btree (payment_method_id, business_id);


--
-- Name: sale_payments_sale_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_payments_sale_idx ON public.sale_payments USING btree (sale_id);


--
-- Name: sale_return_items_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_return_items_branch_idx ON public.sale_return_items USING btree (branch_id);


--
-- Name: sale_return_items_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_return_items_business_idx ON public.sale_return_items USING btree (business_id);


--
-- Name: sale_return_items_item_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_return_items_item_idx ON public.sale_return_items USING btree (sale_item_id, business_id);


--
-- Name: sale_returns_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_returns_branch_idx ON public.sale_returns USING btree (branch_id, created_at DESC);


--
-- Name: sale_returns_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_returns_business_idx ON public.sale_returns USING btree (business_id);


--
-- Name: sale_returns_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sale_returns_key_uq ON public.sale_returns USING btree (created_by, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: sale_returns_method_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_returns_method_idx ON public.sale_returns USING btree (refund_method_id, business_id);


--
-- Name: sale_returns_sale_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_returns_sale_idx ON public.sale_returns USING btree (sale_id, branch_id);


--
-- Name: sale_returns_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sale_returns_session_idx ON public.sale_returns USING btree (session_id, branch_id);


--
-- Name: sales_branch_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sales_branch_idx ON public.sales USING btree (branch_id, created_at DESC);


--
-- Name: sales_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sales_business_idx ON public.sales USING btree (business_id);


--
-- Name: sales_cashier_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sales_cashier_idx ON public.sales USING btree (cashier_id);


--
-- Name: sales_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sales_customer_idx ON public.sales USING btree (customer_id);


--
-- Name: sales_key_uq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX sales_key_uq ON public.sales USING btree (cashier_id, idempotency_key) WHERE (idempotency_key IS NOT NULL);


--
-- Name: sales_session_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sales_session_idx ON public.sales USING btree (session_id);


--
-- Name: stock_levels_variant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX stock_levels_variant_idx ON public.stock_levels USING btree (variant_id);


--
-- Name: ux_categories_biz_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_categories_biz_name ON public.categories USING btree (business_id, lower(TRIM(BOTH FROM name)));


--
-- Name: ux_customers_branch_phone; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_customers_branch_phone ON public.customers USING btree (branch_id, lower(TRIM(BOTH FROM phone))) WHERE ((phone IS NOT NULL) AND (TRIM(BOTH FROM phone) <> ''::text));


--
-- Name: ux_payment_methods_biz_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_payment_methods_biz_name ON public.payment_methods USING btree (business_id, lower(TRIM(BOTH FROM name)));


--
-- Name: ux_purchases_invoice; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_purchases_invoice ON public.purchases USING btree (business_id, supplier_id, lower(TRIM(BOTH FROM invoice_ref))) WHERE ((invoice_ref IS NOT NULL) AND (TRIM(BOTH FROM invoice_ref) <> ''::text));


--
-- Name: ux_suppliers_biz_name; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_suppliers_biz_name ON public.suppliers USING btree (business_id, lower(TRIM(BOTH FROM name)));


--
-- Name: ux_variants_product_size_color; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_variants_product_size_color ON public.product_variants USING btree (product_id, lower(TRIM(BOTH FROM size)), lower(TRIM(BOTH FROM color)));


--
-- Name: variant_costs_business_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX variant_costs_business_idx ON public.variant_costs USING btree (business_id);


--
-- Name: variant_costs_updated_by_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX variant_costs_updated_by_idx ON public.variant_costs USING btree (updated_by);


--
-- Name: variants_product_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX variants_product_idx ON public.product_variants USING btree (product_id);


--
-- Name: assignments audit_assignments; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_assignments AFTER INSERT OR UPDATE ON public.assignments FOR EACH ROW EXECUTE FUNCTION private.audit_row_change();


--
-- Name: branches audit_branches; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_branches AFTER INSERT OR UPDATE ON public.branches FOR EACH ROW EXECUTE FUNCTION private.audit_row_change();


--
-- Name: businesses audit_businesses; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_businesses AFTER INSERT OR UPDATE ON public.businesses FOR EACH ROW EXECUTE FUNCTION private.audit_row_change();


--
-- Name: categories audit_categories; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_categories AFTER INSERT OR UPDATE ON public.categories FOR EACH ROW EXECUTE FUNCTION private.audit_row_change();


--
-- Name: customers audit_customers; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_customers AFTER INSERT OR UPDATE ON public.customers FOR EACH ROW EXECUTE FUNCTION private.audit_row_change();


--
-- Name: audit_log audit_log_immutable; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_log_immutable BEFORE DELETE OR UPDATE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION private.audit_immutable();


--
-- Name: payment_methods audit_payment_methods; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_payment_methods AFTER INSERT OR UPDATE ON public.payment_methods FOR EACH ROW EXECUTE FUNCTION private.audit_row_change();


--
-- Name: profiles audit_profiles; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_profiles AFTER INSERT OR UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION private.audit_row_change();


--
-- Name: suppliers audit_suppliers; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_suppliers AFTER INSERT OR UPDATE ON public.suppliers FOR EACH ROW EXECUTE FUNCTION private.audit_row_change();


--
-- Name: variant_costs audit_variant_costs; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_variant_costs AFTER INSERT OR UPDATE ON public.variant_costs FOR EACH ROW EXECUTE FUNCTION private.audit_row_change();


--
-- Name: product_variants audit_variants; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER audit_variants AFTER INSERT OR UPDATE ON public.product_variants FOR EACH ROW EXECUTE FUNCTION private.audit_row_change();


--
-- Name: businesses businesses_seed_payment_methods; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER businesses_seed_payment_methods AFTER INSERT ON public.businesses FOR EACH ROW EXECUTE FUNCTION private.seed_payment_methods();


--
-- Name: finance_debt_payments finance_debt_payments_sync; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER finance_debt_payments_sync AFTER INSERT OR DELETE OR UPDATE ON public.finance_debt_payments FOR EACH ROW EXECUTE FUNCTION private.sync_finance_debt_paid();


--
-- Name: finance_loan_payments finance_loan_payments_sync; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER finance_loan_payments_sync AFTER INSERT OR DELETE OR UPDATE ON public.finance_loan_payments FOR EACH ROW EXECUTE FUNCTION private.sync_finance_loan_paid();


--
-- Name: quiniela_participants quiniela-push; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER "quiniela-push" AFTER INSERT OR UPDATE ON public.quiniela_participants FOR EACH ROW EXECUTE FUNCTION supabase_functions.http_request('https://wjaqdcetptqtfpecgvup.supabase.co/functions/v1/quiniela-push', 'POST', '{"Content-type":"application/json","x-webhook-secret":"d058842ea3764fe05ea1ca0845950ba684c65caee7755830"}', '{}', '5000');


--
-- Name: quiniela_participants quiniela_participants_after_submit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER quiniela_participants_after_submit BEFORE UPDATE ON public.quiniela_participants FOR EACH ROW EXECUTE FUNCTION public.quiniela_participants_block_name_after_submit();


--
-- Name: quiniela_picks quiniela_picks_after_submit; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER quiniela_picks_after_submit BEFORE INSERT OR UPDATE ON public.quiniela_picks FOR EACH ROW EXECUTE FUNCTION public.quiniela_picks_block_after_submit();


--
-- Name: quiniela_picks quiniela_picks_kickoff; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER quiniela_picks_kickoff BEFORE INSERT OR UPDATE ON public.quiniela_picks FOR EACH ROW EXECUTE FUNCTION public.quiniela_picks_check_kickoff();


--
-- Name: assignments assignments_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: assignments assignments_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: assignments assignments_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.assignments
    ADD CONSTRAINT assignments_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: branch_counters branch_counters_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.branch_counters
    ADD CONSTRAINT branch_counters_branch_id_fkey FOREIGN KEY (branch_id) REFERENCES public.branches(id) ON DELETE CASCADE;


--
-- Name: branches branches_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.branches
    ADD CONSTRAINT branches_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: business_payment_info business_payment_info_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_payment_info
    ADD CONSTRAINT business_payment_info_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: cash_movements cash_movements_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_movements
    ADD CONSTRAINT cash_movements_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: cash_movements cash_movements_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_movements
    ADD CONSTRAINT cash_movements_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: cash_movements cash_movements_session_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_movements
    ADD CONSTRAINT cash_movements_session_id_branch_id_fkey FOREIGN KEY (session_id, branch_id) REFERENCES public.cash_sessions(id, branch_id) ON DELETE RESTRICT;


--
-- Name: cash_sessions cash_sessions_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_sessions
    ADD CONSTRAINT cash_sessions_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: cash_sessions cash_sessions_cashier_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_sessions
    ADD CONSTRAINT cash_sessions_cashier_id_fkey FOREIGN KEY (cashier_id) REFERENCES public.profiles(id) ON DELETE RESTRICT;


--
-- Name: cash_sessions cash_sessions_closed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cash_sessions
    ADD CONSTRAINT cash_sessions_closed_by_fkey FOREIGN KEY (closed_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: categories categories_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.categories
    ADD CONSTRAINT categories_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: checador_bases checador_bases_route_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_bases
    ADD CONSTRAINT checador_bases_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.checador_routes(id) ON DELETE CASCADE;


--
-- Name: checador_checkins checador_checkins_checkpoint_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_checkins
    ADD CONSTRAINT checador_checkins_checkpoint_id_fkey FOREIGN KEY (checkpoint_id) REFERENCES public.checador_checkpoints(id) ON DELETE CASCADE;


--
-- Name: checador_checkins checador_checkins_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_checkins
    ADD CONSTRAINT checador_checkins_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.checador_role_items(id) ON DELETE CASCADE;


--
-- Name: checador_checkins checador_checkins_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_checkins
    ADD CONSTRAINT checador_checkins_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.checador_roles(id) ON DELETE CASCADE;


--
-- Name: checador_checkpoint_times checador_checkpoint_times_checkpoint_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_checkpoint_times
    ADD CONSTRAINT checador_checkpoint_times_checkpoint_id_fkey FOREIGN KEY (checkpoint_id) REFERENCES public.checador_checkpoints(id) ON DELETE CASCADE;


--
-- Name: checador_checkpoints checador_checkpoints_route_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_checkpoints
    ADD CONSTRAINT checador_checkpoints_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.checador_routes(id) ON DELETE CASCADE;


--
-- Name: checador_departures checador_departures_base_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_departures
    ADD CONSTRAINT checador_departures_base_id_fkey FOREIGN KEY (base_id) REFERENCES public.checador_bases(id) ON DELETE SET NULL;


--
-- Name: checador_departures checador_departures_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_departures
    ADD CONSTRAINT checador_departures_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.checador_role_items(id) ON DELETE CASCADE;


--
-- Name: checador_departures checador_departures_route_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_departures
    ADD CONSTRAINT checador_departures_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.checador_routes(id) ON DELETE CASCADE;


--
-- Name: checador_departures checador_departures_unit_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_departures
    ADD CONSTRAINT checador_departures_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES public.checador_units(id) ON DELETE SET NULL;


--
-- Name: checador_departures checador_departures_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_departures
    ADD CONSTRAINT checador_departures_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: checador_driver_changes checador_driver_changes_from_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_driver_changes
    ADD CONSTRAINT checador_driver_changes_from_driver_id_fkey FOREIGN KEY (from_driver_id) REFERENCES public.checador_drivers(id) ON DELETE SET NULL;


--
-- Name: checador_driver_changes checador_driver_changes_to_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_driver_changes
    ADD CONSTRAINT checador_driver_changes_to_driver_id_fkey FOREIGN KEY (to_driver_id) REFERENCES public.checador_drivers(id) ON DELETE SET NULL;


--
-- Name: checador_driver_changes checador_driver_changes_unit_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_driver_changes
    ADD CONSTRAINT checador_driver_changes_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES public.checador_units(id) ON DELETE CASCADE;


--
-- Name: checador_driver_changes checador_driver_changes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_driver_changes
    ADD CONSTRAINT checador_driver_changes_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: checador_drivers checador_drivers_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_drivers
    ADD CONSTRAINT checador_drivers_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: checador_permits checador_permits_unit_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_permits
    ADD CONSTRAINT checador_permits_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES public.checador_units(id) ON DELETE CASCADE;


--
-- Name: checador_positions checador_positions_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_positions
    ADD CONSTRAINT checador_positions_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.checador_roles(id) ON DELETE SET NULL;


--
-- Name: checador_positions checador_positions_unit_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_positions
    ADD CONSTRAINT checador_positions_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES public.checador_units(id) ON DELETE CASCADE;


--
-- Name: checador_report_entries checador_report_entries_route_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_report_entries
    ADD CONSTRAINT checador_report_entries_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.checador_routes(id) ON DELETE CASCADE;


--
-- Name: checador_report_entries checador_report_entries_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_report_entries
    ADD CONSTRAINT checador_report_entries_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: checador_role_items checador_role_items_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_items
    ADD CONSTRAINT checador_role_items_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.checador_drivers(id) ON DELETE SET NULL;


--
-- Name: checador_role_items checador_role_items_role_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_items
    ADD CONSTRAINT checador_role_items_role_id_fkey FOREIGN KEY (role_id) REFERENCES public.checador_roles(id) ON DELETE CASCADE;


--
-- Name: checador_role_items checador_role_items_unit_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_items
    ADD CONSTRAINT checador_role_items_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES public.checador_units(id) ON DELETE SET NULL;


--
-- Name: checador_role_rounds checador_role_rounds_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_rounds
    ADD CONSTRAINT checador_role_rounds_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.checador_role_items(id) ON DELETE CASCADE;


--
-- Name: checador_role_templates checador_role_templates_route_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_templates
    ADD CONSTRAINT checador_role_templates_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.checador_routes(id) ON DELETE CASCADE;


--
-- Name: checador_role_templates checador_role_templates_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_role_templates
    ADD CONSTRAINT checador_role_templates_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: checador_roles checador_roles_route_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_roles
    ADD CONSTRAINT checador_roles_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.checador_routes(id) ON DELETE CASCADE;


--
-- Name: checador_roles checador_roles_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_roles
    ADD CONSTRAINT checador_roles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: checador_route_access checador_route_access_granted_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_route_access
    ADD CONSTRAINT checador_route_access_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES auth.users(id) ON DELETE SET NULL;


--
-- Name: checador_route_access checador_route_access_route_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_route_access
    ADD CONSTRAINT checador_route_access_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.checador_routes(id) ON DELETE CASCADE;


--
-- Name: checador_route_access checador_route_access_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_route_access
    ADD CONSTRAINT checador_route_access_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: checador_route_paths checador_route_paths_route_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_route_paths
    ADD CONSTRAINT checador_route_paths_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.checador_routes(id) ON DELETE CASCADE;


--
-- Name: checador_routes checador_routes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_routes
    ADD CONSTRAINT checador_routes_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: checador_units checador_units_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_units
    ADD CONSTRAINT checador_units_driver_id_fkey FOREIGN KEY (driver_id) REFERENCES public.checador_drivers(id) ON DELETE SET NULL;


--
-- Name: checador_units checador_units_route_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_units
    ADD CONSTRAINT checador_units_route_id_fkey FOREIGN KEY (route_id) REFERENCES public.checador_routes(id) ON DELETE SET NULL;


--
-- Name: checador_units checador_units_substitute_driver_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_units
    ADD CONSTRAINT checador_units_substitute_driver_id_fkey FOREIGN KEY (substitute_driver_id) REFERENCES public.checador_drivers(id) ON DELETE SET NULL;


--
-- Name: checador_units checador_units_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_units
    ADD CONSTRAINT checador_units_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: checador_users checador_users_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_users
    ADD CONSTRAINT checador_users_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: checador_workshops checador_workshops_unit_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checador_workshops
    ADD CONSTRAINT checador_workshops_unit_id_fkey FOREIGN KEY (unit_id) REFERENCES public.checador_units(id) ON DELETE CASCADE;


--
-- Name: coupons coupons_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.coupons
    ADD CONSTRAINT coupons_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: credit_payments credit_payments_cashier_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_payments
    ADD CONSTRAINT credit_payments_cashier_id_fkey FOREIGN KEY (cashier_id) REFERENCES public.profiles(id) ON DELETE RESTRICT;


--
-- Name: credit_payments credit_payments_credit_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_payments
    ADD CONSTRAINT credit_payments_credit_id_branch_id_fkey FOREIGN KEY (credit_id, branch_id) REFERENCES public.credits(id, branch_id) ON DELETE RESTRICT;


--
-- Name: credit_payments credit_payments_payment_method_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_payments
    ADD CONSTRAINT credit_payments_payment_method_id_business_id_fkey FOREIGN KEY (payment_method_id, business_id) REFERENCES public.payment_methods(id, business_id) ON DELETE RESTRICT;


--
-- Name: credit_payments credit_payments_sale_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_payments
    ADD CONSTRAINT credit_payments_sale_id_branch_id_fkey FOREIGN KEY (sale_id, branch_id) REFERENCES public.sales(id, branch_id) ON DELETE RESTRICT;


--
-- Name: credit_payments credit_payments_session_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credit_payments
    ADD CONSTRAINT credit_payments_session_id_branch_id_fkey FOREIGN KEY (session_id, branch_id) REFERENCES public.cash_sessions(id, branch_id) ON DELETE RESTRICT;


--
-- Name: credits credits_customer_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credits
    ADD CONSTRAINT credits_customer_id_branch_id_fkey FOREIGN KEY (customer_id, branch_id) REFERENCES public.customers(id, branch_id) ON DELETE RESTRICT;


--
-- Name: credits credits_sale_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credits
    ADD CONSTRAINT credits_sale_id_branch_id_fkey FOREIGN KEY (sale_id, branch_id) REFERENCES public.sales(id, branch_id) ON DELETE RESTRICT;


--
-- Name: customers customers_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customers
    ADD CONSTRAINT customers_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: delivery_zones delivery_zones_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.delivery_zones
    ADD CONSTRAINT delivery_zones_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: employee_devices employee_devices_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employee_devices
    ADD CONSTRAINT employee_devices_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: employee_pins employee_pins_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employee_pins
    ADD CONSTRAINT employee_pins_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: employee_pins employee_pins_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.employee_pins
    ADD CONSTRAINT employee_pins_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;


--
-- Name: error_reports error_reports_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.error_reports
    ADD CONSTRAINT error_reports_branch_id_fkey FOREIGN KEY (branch_id) REFERENCES public.branches(id);


--
-- Name: error_reports error_reports_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.error_reports
    ADD CONSTRAINT error_reports_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id);


--
-- Name: error_reports error_reports_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.error_reports
    ADD CONSTRAINT error_reports_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: exchange_costs exchange_costs_exchange_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.exchange_costs
    ADD CONSTRAINT exchange_costs_exchange_id_fkey FOREIGN KEY (exchange_id) REFERENCES public.sale_exchanges(id) ON DELETE RESTRICT;


--
-- Name: expenses expenses_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: expenses expenses_cash_movement_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_cash_movement_id_fkey FOREIGN KEY (cash_movement_id) REFERENCES public.cash_movements(id) ON DELETE RESTRICT;


--
-- Name: expenses expenses_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: expenses expenses_session_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.expenses
    ADD CONSTRAINT expenses_session_id_branch_id_fkey FOREIGN KEY (session_id, branch_id) REFERENCES public.cash_sessions(id, branch_id) ON DELETE RESTRICT;


--
-- Name: finance_accounts finance_accounts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_accounts
    ADD CONSTRAINT finance_accounts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_budgets finance_budgets_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_budgets
    ADD CONSTRAINT finance_budgets_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.finance_categories(id) ON DELETE CASCADE;


--
-- Name: finance_budgets finance_budgets_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_budgets
    ADD CONSTRAINT finance_budgets_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_categories finance_categories_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_categories
    ADD CONSTRAINT finance_categories_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_credit_cards finance_credit_cards_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_credit_cards
    ADD CONSTRAINT finance_credit_cards_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.finance_accounts(id) ON DELETE CASCADE;


--
-- Name: finance_credit_cards finance_credit_cards_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_credit_cards
    ADD CONSTRAINT finance_credit_cards_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_debt_payments finance_debt_payments_debt_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_debt_payments
    ADD CONSTRAINT finance_debt_payments_debt_id_fkey FOREIGN KEY (debt_id) REFERENCES public.finance_debts(id) ON DELETE CASCADE;


--
-- Name: finance_debts finance_debts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_debts
    ADD CONSTRAINT finance_debts_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_entries finance_entries_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_entries
    ADD CONSTRAINT finance_entries_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_household_members finance_household_members_household_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_household_members
    ADD CONSTRAINT finance_household_members_household_id_fkey FOREIGN KEY (household_id) REFERENCES public.finance_households(id) ON DELETE CASCADE;


--
-- Name: finance_household_members finance_household_members_invited_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_household_members
    ADD CONSTRAINT finance_household_members_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES auth.users(id);


--
-- Name: finance_household_members finance_household_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_household_members
    ADD CONSTRAINT finance_household_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_households finance_households_owner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_households
    ADD CONSTRAINT finance_households_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES auth.users(id);


--
-- Name: finance_import_batches finance_import_batches_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_import_batches
    ADD CONSTRAINT finance_import_batches_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_installments finance_installments_transaction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_installments
    ADD CONSTRAINT finance_installments_transaction_id_fkey FOREIGN KEY (transaction_id) REFERENCES public.finance_transactions(id) ON DELETE CASCADE;


--
-- Name: finance_installments finance_installments_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_installments
    ADD CONSTRAINT finance_installments_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_loan_payments finance_loan_payments_loan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_loan_payments
    ADD CONSTRAINT finance_loan_payments_loan_id_fkey FOREIGN KEY (loan_id) REFERENCES public.finance_loans(id) ON DELETE CASCADE;


--
-- Name: finance_loans finance_loans_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_loans
    ADD CONSTRAINT finance_loans_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_payees finance_payees_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_payees
    ADD CONSTRAINT finance_payees_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_recurring_rules finance_recurring_rules_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_recurring_rules
    ADD CONSTRAINT finance_recurring_rules_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.finance_accounts(id) ON DELETE RESTRICT;


--
-- Name: finance_recurring_rules finance_recurring_rules_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_recurring_rules
    ADD CONSTRAINT finance_recurring_rules_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.finance_categories(id) ON DELETE SET NULL;


--
-- Name: finance_recurring_rules finance_recurring_rules_dest_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_recurring_rules
    ADD CONSTRAINT finance_recurring_rules_dest_account_id_fkey FOREIGN KEY (dest_account_id) REFERENCES public.finance_accounts(id) ON DELETE RESTRICT;


--
-- Name: finance_recurring_rules finance_recurring_rules_payee_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_recurring_rules
    ADD CONSTRAINT finance_recurring_rules_payee_id_fkey FOREIGN KEY (payee_id) REFERENCES public.finance_payees(id) ON DELETE SET NULL;


--
-- Name: finance_recurring_rules finance_recurring_rules_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_recurring_rules
    ADD CONSTRAINT finance_recurring_rules_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_savings_goals finance_savings_goals_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_savings_goals
    ADD CONSTRAINT finance_savings_goals_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.finance_accounts(id) ON DELETE SET NULL;


--
-- Name: finance_savings_goals finance_savings_goals_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_savings_goals
    ADD CONSTRAINT finance_savings_goals_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_tags finance_tags_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_tags
    ADD CONSTRAINT finance_tags_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_transaction_splits finance_transaction_splits_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transaction_splits
    ADD CONSTRAINT finance_transaction_splits_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.finance_categories(id) ON DELETE RESTRICT;


--
-- Name: finance_transaction_splits finance_transaction_splits_transaction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transaction_splits
    ADD CONSTRAINT finance_transaction_splits_transaction_id_fkey FOREIGN KEY (transaction_id) REFERENCES public.finance_transactions(id) ON DELETE CASCADE;


--
-- Name: finance_transaction_tags finance_transaction_tags_tag_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transaction_tags
    ADD CONSTRAINT finance_transaction_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES public.finance_tags(id) ON DELETE CASCADE;


--
-- Name: finance_transaction_tags finance_transaction_tags_transaction_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transaction_tags
    ADD CONSTRAINT finance_transaction_tags_transaction_id_fkey FOREIGN KEY (transaction_id) REFERENCES public.finance_transactions(id) ON DELETE CASCADE;


--
-- Name: finance_transactions finance_transactions_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transactions
    ADD CONSTRAINT finance_transactions_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.finance_accounts(id) ON DELETE RESTRICT;


--
-- Name: finance_transactions finance_transactions_category_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transactions
    ADD CONSTRAINT finance_transactions_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.finance_categories(id) ON DELETE SET NULL;


--
-- Name: finance_transactions finance_transactions_dest_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transactions
    ADD CONSTRAINT finance_transactions_dest_account_id_fkey FOREIGN KEY (dest_account_id) REFERENCES public.finance_accounts(id) ON DELETE RESTRICT;


--
-- Name: finance_transactions finance_transactions_payee_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transactions
    ADD CONSTRAINT finance_transactions_payee_id_fkey FOREIGN KEY (payee_id) REFERENCES public.finance_payees(id) ON DELETE SET NULL;


--
-- Name: finance_transactions finance_transactions_recurring_rule_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transactions
    ADD CONSTRAINT finance_transactions_recurring_rule_id_fkey FOREIGN KEY (recurring_rule_id) REFERENCES public.finance_recurring_rules(id) ON DELETE SET NULL;


--
-- Name: finance_transactions finance_transactions_trip_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transactions
    ADD CONSTRAINT finance_transactions_trip_id_fkey FOREIGN KEY (trip_id) REFERENCES public.finance_trips(id) ON DELETE SET NULL;


--
-- Name: finance_transactions finance_transactions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_transactions
    ADD CONSTRAINT finance_transactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_trips finance_trips_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_trips
    ADD CONSTRAINT finance_trips_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: finance_user_settings finance_user_settings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.finance_user_settings
    ADD CONSTRAINT finance_user_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);


--
-- Name: inventory_movements inventory_movements_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_movements
    ADD CONSTRAINT inventory_movements_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: inventory_movements inventory_movements_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_movements
    ADD CONSTRAINT inventory_movements_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: inventory_movements inventory_movements_transfer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_movements
    ADD CONSTRAINT inventory_movements_transfer_id_fkey FOREIGN KEY (transfer_id) REFERENCES public.inventory_transfers(id) ON DELETE RESTRICT;


--
-- Name: inventory_movements inventory_movements_variant_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_movements
    ADD CONSTRAINT inventory_movements_variant_id_business_id_fkey FOREIGN KEY (variant_id, business_id) REFERENCES public.product_variants(id, business_id) ON DELETE RESTRICT;


--
-- Name: inventory_transfers inventory_transfers_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transfers
    ADD CONSTRAINT inventory_transfers_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: inventory_transfers inventory_transfers_from_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transfers
    ADD CONSTRAINT inventory_transfers_from_branch_id_business_id_fkey FOREIGN KEY (from_branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: inventory_transfers inventory_transfers_to_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transfers
    ADD CONSTRAINT inventory_transfers_to_branch_id_business_id_fkey FOREIGN KEY (to_branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: inventory_transfers inventory_transfers_variant_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inventory_transfers
    ADD CONSTRAINT inventory_transfers_variant_id_business_id_fkey FOREIGN KEY (variant_id, business_id) REFERENCES public.product_variants(id, business_id) ON DELETE RESTRICT;


--
-- Name: online_order_items online_order_items_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.online_order_items
    ADD CONSTRAINT online_order_items_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.online_orders(id) ON DELETE RESTRICT;


--
-- Name: online_order_payments online_order_payments_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.online_order_payments
    ADD CONSTRAINT online_order_payments_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: online_order_payments online_order_payments_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.online_order_payments
    ADD CONSTRAINT online_order_payments_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.online_orders(id) ON DELETE RESTRICT;


--
-- Name: online_orders online_orders_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.online_orders
    ADD CONSTRAINT online_orders_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: online_orders online_orders_delivery_zone_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.online_orders
    ADD CONSTRAINT online_orders_delivery_zone_id_fkey FOREIGN KEY (delivery_zone_id) REFERENCES public.delivery_zones(id) ON DELETE SET NULL;


--
-- Name: online_orders online_orders_sale_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.online_orders
    ADD CONSTRAINT online_orders_sale_id_fkey FOREIGN KEY (sale_id) REFERENCES public.sales(id) ON DELETE RESTRICT;


--
-- Name: payment_methods payment_methods_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.payment_methods
    ADD CONSTRAINT payment_methods_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: product_variants product_variants_product_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_variants
    ADD CONSTRAINT product_variants_product_id_business_id_fkey FOREIGN KEY (product_id, business_id) REFERENCES public.products(id, business_id) ON DELETE RESTRICT;


--
-- Name: products products_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: products products_category_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_category_id_business_id_fkey FOREIGN KEY (category_id, business_id) REFERENCES public.categories(id, business_id) ON DELETE RESTRICT;


--
-- Name: profiles profiles_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: purchase_items purchase_items_purchase_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_items
    ADD CONSTRAINT purchase_items_purchase_id_branch_id_fkey FOREIGN KEY (purchase_id, branch_id) REFERENCES public.purchases(id, branch_id) ON DELETE RESTRICT;


--
-- Name: purchase_items purchase_items_variant_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchase_items
    ADD CONSTRAINT purchase_items_variant_id_business_id_fkey FOREIGN KEY (variant_id, business_id) REFERENCES public.product_variants(id, business_id) ON DELETE RESTRICT;


--
-- Name: purchases purchases_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchases
    ADD CONSTRAINT purchases_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: purchases purchases_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchases
    ADD CONSTRAINT purchases_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: purchases purchases_supplier_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.purchases
    ADD CONSTRAINT purchases_supplier_id_business_id_fkey FOREIGN KEY (supplier_id, business_id) REFERENCES public.suppliers(id, business_id) ON DELETE RESTRICT;


--
-- Name: quiniela_matches quiniela_matches_round_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_matches
    ADD CONSTRAINT quiniela_matches_round_id_fkey FOREIGN KEY (round_id) REFERENCES public.quiniela_rounds(id) ON DELETE CASCADE;


--
-- Name: quiniela_participants quiniela_participants_round_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_participants
    ADD CONSTRAINT quiniela_participants_round_id_fkey FOREIGN KEY (round_id) REFERENCES public.quiniela_rounds(id) ON DELETE CASCADE;


--
-- Name: quiniela_picks quiniela_picks_match_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_picks
    ADD CONSTRAINT quiniela_picks_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.quiniela_matches(id) ON DELETE CASCADE;


--
-- Name: quiniela_picks quiniela_picks_participant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_picks
    ADD CONSTRAINT quiniela_picks_participant_id_fkey FOREIGN KEY (participant_id) REFERENCES public.quiniela_participants(id) ON DELETE CASCADE;


--
-- Name: quiniela_picks quiniela_picks_round_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_picks
    ADD CONSTRAINT quiniela_picks_round_id_fkey FOREIGN KEY (round_id) REFERENCES public.quiniela_rounds(id) ON DELETE CASCADE;


--
-- Name: quiniela_publications quiniela_publications_match_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_publications
    ADD CONSTRAINT quiniela_publications_match_id_fkey FOREIGN KEY (match_id) REFERENCES public.quiniela_matches(id) ON DELETE SET NULL;


--
-- Name: quiniela_publications quiniela_publications_round_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_publications
    ADD CONSTRAINT quiniela_publications_round_id_fkey FOREIGN KEY (round_id) REFERENCES public.quiniela_rounds(id) ON DELETE CASCADE;


--
-- Name: quiniela_push_subscriptions quiniela_push_subscriptions_participant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_push_subscriptions
    ADD CONSTRAINT quiniela_push_subscriptions_participant_id_fkey FOREIGN KEY (participant_id) REFERENCES public.quiniela_participants(id) ON DELETE CASCADE;


--
-- Name: quiniela_rounds quiniela_rounds_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quiniela_rounds
    ADD CONSTRAINT quiniela_rounds_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id);


--
-- Name: sale_exchange_payments sale_exchange_payments_exchange_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchange_payments
    ADD CONSTRAINT sale_exchange_payments_exchange_id_branch_id_fkey FOREIGN KEY (exchange_id, branch_id) REFERENCES public.sale_exchanges(id, branch_id) ON DELETE RESTRICT;


--
-- Name: sale_exchange_payments sale_exchange_payments_payment_method_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchange_payments
    ADD CONSTRAINT sale_exchange_payments_payment_method_id_business_id_fkey FOREIGN KEY (payment_method_id, business_id) REFERENCES public.payment_methods(id, business_id) ON DELETE RESTRICT;


--
-- Name: sale_exchanges sale_exchanges_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchanges
    ADD CONSTRAINT sale_exchanges_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: sale_exchanges sale_exchanges_cashier_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchanges
    ADD CONSTRAINT sale_exchanges_cashier_id_fkey FOREIGN KEY (cashier_id) REFERENCES public.profiles(id) ON DELETE RESTRICT;


--
-- Name: sale_exchanges sale_exchanges_new_variant_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchanges
    ADD CONSTRAINT sale_exchanges_new_variant_id_business_id_fkey FOREIGN KEY (new_variant_id, business_id) REFERENCES public.product_variants(id, business_id) ON DELETE RESTRICT;


--
-- Name: sale_exchanges sale_exchanges_original_variant_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchanges
    ADD CONSTRAINT sale_exchanges_original_variant_id_business_id_fkey FOREIGN KEY (original_variant_id, business_id) REFERENCES public.product_variants(id, business_id) ON DELETE RESTRICT;


--
-- Name: sale_exchanges sale_exchanges_sale_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchanges
    ADD CONSTRAINT sale_exchanges_sale_id_branch_id_fkey FOREIGN KEY (sale_id, branch_id) REFERENCES public.sales(id, branch_id) ON DELETE RESTRICT;


--
-- Name: sale_exchanges sale_exchanges_sale_item_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchanges
    ADD CONSTRAINT sale_exchanges_sale_item_id_business_id_fkey FOREIGN KEY (sale_item_id, business_id) REFERENCES public.sale_items(id, business_id) ON DELETE RESTRICT;


--
-- Name: sale_exchanges sale_exchanges_session_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_exchanges
    ADD CONSTRAINT sale_exchanges_session_id_branch_id_fkey FOREIGN KEY (session_id, branch_id) REFERENCES public.cash_sessions(id, branch_id) ON DELETE RESTRICT;


--
-- Name: sale_item_costs sale_item_costs_sale_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_item_costs
    ADD CONSTRAINT sale_item_costs_sale_item_id_fkey FOREIGN KEY (sale_item_id) REFERENCES public.sale_items(id) ON DELETE RESTRICT;


--
-- Name: sale_items sale_items_sale_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_items
    ADD CONSTRAINT sale_items_sale_id_branch_id_fkey FOREIGN KEY (sale_id, branch_id) REFERENCES public.sales(id, branch_id) ON DELETE RESTRICT;


--
-- Name: sale_items sale_items_variant_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_items
    ADD CONSTRAINT sale_items_variant_id_business_id_fkey FOREIGN KEY (variant_id, business_id) REFERENCES public.product_variants(id, business_id) ON DELETE RESTRICT;


--
-- Name: sale_payments sale_payments_payment_method_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_payments
    ADD CONSTRAINT sale_payments_payment_method_id_business_id_fkey FOREIGN KEY (payment_method_id, business_id) REFERENCES public.payment_methods(id, business_id) ON DELETE RESTRICT;


--
-- Name: sale_payments sale_payments_sale_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_payments
    ADD CONSTRAINT sale_payments_sale_id_branch_id_fkey FOREIGN KEY (sale_id, branch_id) REFERENCES public.sales(id, branch_id) ON DELETE RESTRICT;


--
-- Name: sale_return_items sale_return_items_return_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_return_items
    ADD CONSTRAINT sale_return_items_return_id_branch_id_fkey FOREIGN KEY (return_id, branch_id) REFERENCES public.sale_returns(id, branch_id) ON DELETE RESTRICT;


--
-- Name: sale_return_items sale_return_items_sale_item_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_return_items
    ADD CONSTRAINT sale_return_items_sale_item_id_business_id_fkey FOREIGN KEY (sale_item_id, business_id) REFERENCES public.sale_items(id, business_id) ON DELETE RESTRICT;


--
-- Name: sale_returns sale_returns_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_returns
    ADD CONSTRAINT sale_returns_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: sale_returns sale_returns_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_returns
    ADD CONSTRAINT sale_returns_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: sale_returns sale_returns_refund_method_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_returns
    ADD CONSTRAINT sale_returns_refund_method_id_business_id_fkey FOREIGN KEY (refund_method_id, business_id) REFERENCES public.payment_methods(id, business_id) ON DELETE RESTRICT;


--
-- Name: sale_returns sale_returns_sale_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_returns
    ADD CONSTRAINT sale_returns_sale_id_branch_id_fkey FOREIGN KEY (sale_id, branch_id) REFERENCES public.sales(id, branch_id) ON DELETE RESTRICT;


--
-- Name: sale_returns sale_returns_session_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sale_returns
    ADD CONSTRAINT sale_returns_session_id_branch_id_fkey FOREIGN KEY (session_id, branch_id) REFERENCES public.cash_sessions(id, branch_id) ON DELETE RESTRICT;


--
-- Name: sales sales_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: sales sales_cashier_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_cashier_id_fkey FOREIGN KEY (cashier_id) REFERENCES public.profiles(id) ON DELETE RESTRICT;


--
-- Name: sales sales_customer_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_customer_id_branch_id_fkey FOREIGN KEY (customer_id, branch_id) REFERENCES public.customers(id, branch_id) ON DELETE RESTRICT;


--
-- Name: sales sales_session_id_branch_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sales
    ADD CONSTRAINT sales_session_id_branch_id_fkey FOREIGN KEY (session_id, branch_id) REFERENCES public.cash_sessions(id, branch_id) ON DELETE RESTRICT;


--
-- Name: stock_levels stock_levels_branch_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_levels
    ADD CONSTRAINT stock_levels_branch_id_business_id_fkey FOREIGN KEY (branch_id, business_id) REFERENCES public.branches(id, business_id) ON DELETE RESTRICT;


--
-- Name: stock_levels stock_levels_variant_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.stock_levels
    ADD CONSTRAINT stock_levels_variant_id_business_id_fkey FOREIGN KEY (variant_id, business_id) REFERENCES public.product_variants(id, business_id) ON DELETE RESTRICT;


--
-- Name: suppliers suppliers_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.suppliers
    ADD CONSTRAINT suppliers_business_id_fkey FOREIGN KEY (business_id) REFERENCES public.businesses(id) ON DELETE RESTRICT;


--
-- Name: variant_costs variant_costs_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.variant_costs
    ADD CONSTRAINT variant_costs_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.profiles(id) ON DELETE SET NULL;


--
-- Name: variant_costs variant_costs_variant_id_business_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.variant_costs
    ADD CONSTRAINT variant_costs_variant_id_business_id_fkey FOREIGN KEY (variant_id, business_id) REFERENCES public.product_variants(id, business_id) ON DELETE RESTRICT;


--
-- Name: assignments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.assignments ENABLE ROW LEVEL SECURITY;

--
-- Name: assignments assignments_insert_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY assignments_insert_owner ON public.assignments FOR INSERT TO authenticated WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: assignments assignments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY assignments_select ON public.assignments FOR SELECT TO authenticated USING ((( SELECT private.is_owner() AS is_owner) OR ((user_id = ( SELECT auth.uid() AS uid)) AND is_active)));


--
-- Name: assignments assignments_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY assignments_update_owner ON public.assignments FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: audit_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;

--
-- Name: audit_log audit_log_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY audit_log_select_owner ON public.audit_log FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: quiniela_matches auth write matches; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "auth write matches" ON public.quiniela_matches USING ((auth.role() = 'authenticated'::text)) WITH CHECK ((auth.role() = 'authenticated'::text));


--
-- Name: quiniela_participants auth write participants; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "auth write participants" ON public.quiniela_participants USING ((auth.role() = 'authenticated'::text)) WITH CHECK ((auth.role() = 'authenticated'::text));


--
-- Name: quiniela_picks auth write picks; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "auth write picks" ON public.quiniela_picks USING ((auth.role() = 'authenticated'::text)) WITH CHECK ((auth.role() = 'authenticated'::text));


--
-- Name: quiniela_publications auth write publications; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "auth write publications" ON public.quiniela_publications USING ((auth.role() = 'authenticated'::text)) WITH CHECK ((auth.role() = 'authenticated'::text));


--
-- Name: quiniela_rounds auth write rounds; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "auth write rounds" ON public.quiniela_rounds USING ((auth.role() = 'authenticated'::text)) WITH CHECK ((auth.role() = 'authenticated'::text));


--
-- Name: branch_counters; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.branch_counters ENABLE ROW LEVEL SECURITY;

--
-- Name: branches; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;

--
-- Name: branches branches_insert_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY branches_insert_owner ON public.branches FOR INSERT TO authenticated WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: branches branches_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY branches_select ON public.branches FOR SELECT TO authenticated USING (( SELECT private.has_branch_access(branches.id) AS has_branch_access));


--
-- Name: branches branches_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY branches_update_owner ON public.branches FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: business_payment_info; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.business_payment_info ENABLE ROW LEVEL SECURITY;

--
-- Name: business_payment_info business_payment_info_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY business_payment_info_select ON public.business_payment_info FOR SELECT TO authenticated USING (( SELECT private.has_business_access(business_payment_info.business_id) AS has_business_access));


--
-- Name: businesses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.businesses ENABLE ROW LEVEL SECURITY;

--
-- Name: businesses businesses_insert_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY businesses_insert_owner ON public.businesses FOR INSERT TO authenticated WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: businesses businesses_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY businesses_select ON public.businesses FOR SELECT TO authenticated USING (( SELECT private.has_business_access(businesses.id) AS has_business_access));


--
-- Name: businesses businesses_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY businesses_update_owner ON public.businesses FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: cash_movements; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cash_movements ENABLE ROW LEVEL SECURITY;

--
-- Name: cash_movements cash_movements_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY cash_movements_select ON public.cash_movements FOR SELECT TO authenticated USING ((( SELECT private.is_owner() AS is_owner) OR ((created_by = ( SELECT auth.uid() AS uid)) AND ( SELECT private.has_branch_access(cash_movements.branch_id) AS has_branch_access))));


--
-- Name: cash_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cash_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: cash_sessions cash_sessions_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY cash_sessions_select ON public.cash_sessions FOR SELECT TO authenticated USING ((( SELECT private.is_owner() AS is_owner) OR ((cashier_id = ( SELECT auth.uid() AS uid)) AND ( SELECT private.has_branch_access(cash_sessions.branch_id) AS has_branch_access))));


--
-- Name: categories; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

--
-- Name: categories categories_insert_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY categories_insert_owner ON public.categories FOR INSERT TO authenticated WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: categories categories_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY categories_select ON public.categories FOR SELECT TO authenticated USING ((( SELECT private.has_business_access(categories.business_id) AS has_business_access) AND (is_active OR ( SELECT private.is_owner() AS is_owner))));


--
-- Name: categories categories_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY categories_update_owner ON public.categories FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: checador_bases; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_bases ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_bases checador_bases_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_bases_owner ON public.checador_bases TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_bases checador_bases_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_bases_read ON public.checador_bases FOR SELECT TO authenticated USING (public.checador_can_access_route(route_id));


--
-- Name: checador_checkins; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_checkins ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_checkins checador_checkins_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_checkins_read ON public.checador_checkins FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.checador_roles r
  WHERE ((r.id = checador_checkins.role_id) AND public.checador_can_access_route(r.route_id)))));


--
-- Name: checador_checkins checador_checkins_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_checkins_write ON public.checador_checkins TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.checador_roles r
  WHERE ((r.id = checador_checkins.role_id) AND public.checador_can_edit_route(r.route_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.checador_roles r
  WHERE ((r.id = checador_checkins.role_id) AND public.checador_can_edit_route(r.route_id)))));


--
-- Name: checador_checkpoint_times; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_checkpoint_times ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_checkpoint_times checador_checkpoint_times_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_checkpoint_times_owner ON public.checador_checkpoint_times TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_checkpoint_times checador_checkpoint_times_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_checkpoint_times_read ON public.checador_checkpoint_times FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.checador_checkpoints c
  WHERE ((c.id = checador_checkpoint_times.checkpoint_id) AND public.checador_can_access_route(c.route_id)))));


--
-- Name: checador_checkpoints; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_checkpoints ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_checkpoints checador_checkpoints_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_checkpoints_owner ON public.checador_checkpoints TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_checkpoints checador_checkpoints_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_checkpoints_read ON public.checador_checkpoints FOR SELECT TO authenticated USING (public.checador_can_access_route(route_id));


--
-- Name: checador_departures; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_departures ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_departures checador_departures_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_departures_read ON public.checador_departures FOR SELECT TO authenticated USING (public.checador_can_access_route(route_id));


--
-- Name: checador_departures checador_departures_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_departures_write ON public.checador_departures TO authenticated USING (public.checador_can_edit_route(route_id)) WITH CHECK (public.checador_can_edit_route(route_id));


--
-- Name: checador_driver_changes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_driver_changes ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_driver_changes checador_driver_changes_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_driver_changes_owner ON public.checador_driver_changes TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_drivers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_drivers ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_drivers checador_drivers_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_drivers_owner ON public.checador_drivers TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_drivers checador_drivers_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_drivers_read ON public.checador_drivers FOR SELECT TO authenticated USING (public.checador_can_see_driver(id));


--
-- Name: checador_permits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_permits ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_permits checador_permits_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_permits_owner ON public.checador_permits TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_permits checador_permits_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_permits_read ON public.checador_permits FOR SELECT TO authenticated USING ((public.checador_is_boss() OR public.checador_can_see_unit(unit_id)));


--
-- Name: checador_positions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_positions ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_positions checador_positions_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_positions_read ON public.checador_positions FOR SELECT TO authenticated USING ((public.checador_is_boss() OR public.checador_can_see_unit(unit_id)));


--
-- Name: checador_positions checador_positions_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_positions_write ON public.checador_positions TO authenticated USING ((public.checador_is_owner() OR public.checador_can_see_unit(unit_id))) WITH CHECK ((public.checador_is_owner() OR public.checador_can_see_unit(unit_id)));


--
-- Name: checador_report_entries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_report_entries ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_report_entries checador_report_entries_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_report_entries_read ON public.checador_report_entries FOR SELECT TO authenticated USING (public.checador_can_access_route(route_id));


--
-- Name: checador_report_entries checador_report_entries_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_report_entries_write ON public.checador_report_entries TO authenticated USING (public.checador_can_edit_route(route_id)) WITH CHECK (public.checador_can_edit_route(route_id));


--
-- Name: checador_role_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_role_items ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_role_items checador_role_items_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_role_items_read ON public.checador_role_items FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.checador_roles r
  WHERE ((r.id = checador_role_items.role_id) AND public.checador_can_access_route(r.route_id)))));


--
-- Name: checador_role_items checador_role_items_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_role_items_write ON public.checador_role_items TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.checador_roles r
  WHERE ((r.id = checador_role_items.role_id) AND public.checador_can_edit_route(r.route_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.checador_roles r
  WHERE ((r.id = checador_role_items.role_id) AND public.checador_can_edit_route(r.route_id)))));


--
-- Name: checador_role_rounds; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_role_rounds ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_role_rounds checador_role_rounds_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_role_rounds_read ON public.checador_role_rounds FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM (public.checador_role_items i
     JOIN public.checador_roles r ON ((r.id = i.role_id)))
  WHERE ((i.id = checador_role_rounds.item_id) AND public.checador_can_access_route(r.route_id)))));


--
-- Name: checador_role_rounds checador_role_rounds_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_role_rounds_write ON public.checador_role_rounds TO authenticated USING ((EXISTS ( SELECT 1
   FROM (public.checador_role_items i
     JOIN public.checador_roles r ON ((r.id = i.role_id)))
  WHERE ((i.id = checador_role_rounds.item_id) AND public.checador_can_edit_route(r.route_id))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM (public.checador_role_items i
     JOIN public.checador_roles r ON ((r.id = i.role_id)))
  WHERE ((i.id = checador_role_rounds.item_id) AND public.checador_can_edit_route(r.route_id)))));


--
-- Name: checador_role_templates; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_role_templates ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_role_templates checador_role_templates_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_role_templates_read ON public.checador_role_templates FOR SELECT TO authenticated USING (public.checador_can_access_route(route_id));


--
-- Name: checador_role_templates checador_role_templates_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_role_templates_write ON public.checador_role_templates TO authenticated USING (public.checador_can_edit_route(route_id)) WITH CHECK (public.checador_can_edit_route(route_id));


--
-- Name: checador_roles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_roles ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_roles checador_roles_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_roles_read ON public.checador_roles FOR SELECT TO authenticated USING (public.checador_can_access_route(route_id));


--
-- Name: checador_roles checador_roles_write; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_roles_write ON public.checador_roles TO authenticated USING (public.checador_can_edit_route(route_id)) WITH CHECK (public.checador_can_edit_route(route_id));


--
-- Name: checador_route_access; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_route_access ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_route_access checador_route_access_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_route_access_owner ON public.checador_route_access TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_route_access checador_route_access_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_route_access_read ON public.checador_route_access FOR SELECT TO authenticated USING ((public.checador_is_owner() OR (auth.uid() = user_id)));


--
-- Name: checador_route_paths; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_route_paths ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_route_paths checador_route_paths_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_route_paths_owner ON public.checador_route_paths TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_route_paths checador_route_paths_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_route_paths_read ON public.checador_route_paths FOR SELECT TO authenticated USING (public.checador_can_access_route(route_id));


--
-- Name: checador_routes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_routes ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_routes checador_routes_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_routes_owner ON public.checador_routes TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_routes checador_routes_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_routes_read ON public.checador_routes FOR SELECT TO authenticated USING (public.checador_can_access_route(id));


--
-- Name: checador_units; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_units ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_units checador_units_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_units_owner ON public.checador_units TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_units checador_units_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_units_read ON public.checador_units FOR SELECT TO authenticated USING (public.checador_can_see_unit(id));


--
-- Name: checador_users; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_users ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_users checador_users_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_users_owner ON public.checador_users TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: checador_users checador_users_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_users_read ON public.checador_users FOR SELECT TO authenticated USING ((public.checador_is_owner() OR (auth.uid() = user_id)));


--
-- Name: checador_workshops; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checador_workshops ENABLE ROW LEVEL SECURITY;

--
-- Name: checador_workshops checador_workshops_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY checador_workshops_owner ON public.checador_workshops TO authenticated USING (public.checador_is_owner()) WITH CHECK (public.checador_is_owner());


--
-- Name: coupons; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;

--
-- Name: coupons coupons_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY coupons_select ON public.coupons FOR SELECT TO authenticated USING (( SELECT private.has_business_access(coupons.business_id) AS has_business_access));


--
-- Name: credit_payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.credit_payments ENABLE ROW LEVEL SECURITY;

--
-- Name: credit_payments credit_payments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY credit_payments_select ON public.credit_payments FOR SELECT TO authenticated USING (( SELECT private.has_branch_access(credit_payments.branch_id) AS has_branch_access));


--
-- Name: credits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.credits ENABLE ROW LEVEL SECURITY;

--
-- Name: credits credits_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY credits_select ON public.credits FOR SELECT TO authenticated USING (( SELECT private.has_branch_access(credits.branch_id) AS has_branch_access));


--
-- Name: customers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;

--
-- Name: customers customers_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY customers_insert ON public.customers FOR INSERT TO authenticated WITH CHECK (( SELECT private.has_branch_access(customers.branch_id) AS has_branch_access));


--
-- Name: customers customers_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY customers_select ON public.customers FOR SELECT TO authenticated USING ((( SELECT private.has_branch_access(customers.branch_id) AS has_branch_access) AND (is_active OR ( SELECT private.is_owner() AS is_owner))));


--
-- Name: customers customers_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY customers_update_owner ON public.customers FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: delivery_zones; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.delivery_zones ENABLE ROW LEVEL SECURITY;

--
-- Name: delivery_zones delivery_zones_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY delivery_zones_select ON public.delivery_zones FOR SELECT TO authenticated USING (( SELECT private.has_business_access(delivery_zones.business_id) AS has_business_access));


--
-- Name: employee_devices; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.employee_devices ENABLE ROW LEVEL SECURITY;

--
-- Name: employee_pins; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.employee_pins ENABLE ROW LEVEL SECURITY;

--
-- Name: error_reports; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.error_reports ENABLE ROW LEVEL SECURITY;

--
-- Name: error_reports error_reports_delete_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY error_reports_delete_owner ON public.error_reports FOR DELETE TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: error_reports error_reports_insert_auth; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY error_reports_insert_auth ON public.error_reports FOR INSERT TO authenticated WITH CHECK (((user_id IS NULL) OR (user_id = auth.uid())));


--
-- Name: error_reports error_reports_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY error_reports_select_owner ON public.error_reports FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: exchange_costs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.exchange_costs ENABLE ROW LEVEL SECURITY;

--
-- Name: exchange_costs exchange_costs_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY exchange_costs_select_owner ON public.exchange_costs FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: expenses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;

--
-- Name: expenses expenses_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY expenses_select ON public.expenses FOR SELECT TO authenticated USING ((( SELECT private.is_owner() AS is_owner) OR ((created_by = ( SELECT auth.uid() AS uid)) AND ( SELECT private.has_branch_access(expenses.branch_id) AS has_branch_access))));


--
-- Name: finance_accounts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_accounts ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_accounts finance_accounts_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_accounts_delete ON public.finance_accounts FOR DELETE TO authenticated USING (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'editar'::text)));


--
-- Name: finance_accounts finance_accounts_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_accounts_insert ON public.finance_accounts FOR INSERT TO authenticated WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_accounts finance_accounts_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_accounts_select ON public.finance_accounts FOR SELECT TO authenticated USING (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'ver'::text)));


--
-- Name: finance_accounts finance_accounts_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_accounts_update ON public.finance_accounts FOR UPDATE TO authenticated USING (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'editar'::text))) WITH CHECK (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'editar'::text)));


--
-- Name: finance_budgets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_budgets ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_budgets finance_budgets_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_budgets_delete ON public.finance_budgets FOR DELETE TO authenticated USING (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'editar'::text)));


--
-- Name: finance_budgets finance_budgets_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_budgets_insert ON public.finance_budgets FOR INSERT TO authenticated WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_budgets finance_budgets_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_budgets_select ON public.finance_budgets FOR SELECT TO authenticated USING (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'ver'::text)));


--
-- Name: finance_budgets finance_budgets_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_budgets_update ON public.finance_budgets FOR UPDATE TO authenticated USING (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'editar'::text))) WITH CHECK (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'editar'::text)));


--
-- Name: finance_categories; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_categories ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_categories finance_categories_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_categories_own ON public.finance_categories TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_credit_cards; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_credit_cards ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_credit_cards finance_credit_cards_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_credit_cards_own ON public.finance_credit_cards TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_debt_payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_debt_payments ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_debt_payments finance_debt_payments_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_debt_payments_own ON public.finance_debt_payments TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.finance_debts d
  WHERE ((d.id = finance_debt_payments.debt_id) AND (d.user_id = auth.uid()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.finance_debts d
  WHERE ((d.id = finance_debt_payments.debt_id) AND (d.user_id = auth.uid())))));


--
-- Name: finance_debts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_debts ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_debts finance_debts_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_debts_own ON public.finance_debts TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_entries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_entries ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_entries finance_entries_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_entries_own ON public.finance_entries TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_exchange_rates; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_exchange_rates ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_exchange_rates finance_exchange_rates_shared; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_exchange_rates_shared ON public.finance_exchange_rates TO authenticated USING (true) WITH CHECK (true);


--
-- Name: finance_household_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_household_members ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_household_members finance_household_members_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_household_members_delete ON public.finance_household_members FOR DELETE TO authenticated USING (((user_id = auth.uid()) OR (EXISTS ( SELECT 1
   FROM public.finance_households h
  WHERE ((h.id = finance_household_members.household_id) AND (h.owner_id = auth.uid()))))));


--
-- Name: finance_household_members finance_household_members_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_household_members_insert ON public.finance_household_members FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM public.finance_households h
  WHERE ((h.id = finance_household_members.household_id) AND (h.owner_id = auth.uid())))));


--
-- Name: finance_household_members finance_household_members_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_household_members_select ON public.finance_household_members FOR SELECT TO authenticated USING (((lower(invited_email) = lower((auth.jwt() ->> 'email'::text))) OR (EXISTS ( SELECT 1
   FROM public.finance_households h
  WHERE ((h.id = finance_household_members.household_id) AND (h.owner_id = auth.uid())))) OR public.finance_is_household_member(household_id)));


--
-- Name: finance_household_members finance_household_members_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_household_members_update ON public.finance_household_members FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.finance_households h
  WHERE ((h.id = finance_household_members.household_id) AND (h.owner_id = auth.uid()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.finance_households h
  WHERE ((h.id = finance_household_members.household_id) AND (h.owner_id = auth.uid())))));


--
-- Name: finance_households; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_households ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_households finance_households_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_households_delete ON public.finance_households FOR DELETE TO authenticated USING ((owner_id = auth.uid()));


--
-- Name: finance_households finance_households_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_households_insert ON public.finance_households FOR INSERT TO authenticated WITH CHECK ((owner_id = auth.uid()));


--
-- Name: finance_households finance_households_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_households_select ON public.finance_households FOR SELECT TO authenticated USING (((owner_id = auth.uid()) OR public.finance_is_household_member(id)));


--
-- Name: finance_households finance_households_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_households_update ON public.finance_households FOR UPDATE TO authenticated USING ((owner_id = auth.uid())) WITH CHECK ((owner_id = auth.uid()));


--
-- Name: finance_import_batches; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_import_batches ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_import_batches finance_import_batches_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_import_batches_own ON public.finance_import_batches TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_installments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_installments ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_installments finance_installments_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_installments_own ON public.finance_installments TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_loan_payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_loan_payments ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_loan_payments finance_loan_payments_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_loan_payments_own ON public.finance_loan_payments TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.finance_loans l
  WHERE ((l.id = finance_loan_payments.loan_id) AND (l.user_id = auth.uid()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.finance_loans l
  WHERE ((l.id = finance_loan_payments.loan_id) AND (l.user_id = auth.uid())))));


--
-- Name: finance_loans; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_loans ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_loans finance_loans_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_loans_own ON public.finance_loans TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_payees; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_payees ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_payees finance_payees_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_payees_own ON public.finance_payees TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_recurring_rules; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_recurring_rules ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_recurring_rules finance_recurring_rules_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_recurring_rules_own ON public.finance_recurring_rules TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_savings_goals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_savings_goals ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_savings_goals finance_savings_goals_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_savings_goals_own ON public.finance_savings_goals TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_tags; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_tags ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_tags finance_tags_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_tags_own ON public.finance_tags TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_transaction_splits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_transaction_splits ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_transaction_splits finance_transaction_splits_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transaction_splits_delete ON public.finance_transaction_splits FOR DELETE TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.finance_transactions t
  WHERE ((t.id = finance_transaction_splits.transaction_id) AND ((t.user_id = auth.uid()) OR public.finance_shares_household(t.user_id, 'editar'::text))))));


--
-- Name: finance_transaction_splits finance_transaction_splits_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transaction_splits_insert ON public.finance_transaction_splits FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM public.finance_transactions t
  WHERE ((t.id = finance_transaction_splits.transaction_id) AND ((t.user_id = auth.uid()) OR public.finance_shares_household(t.user_id, 'editar'::text))))));


--
-- Name: finance_transaction_splits finance_transaction_splits_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transaction_splits_select ON public.finance_transaction_splits FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.finance_transactions t
  WHERE ((t.id = finance_transaction_splits.transaction_id) AND ((t.user_id = auth.uid()) OR public.finance_shares_household(t.user_id, 'ver'::text))))));


--
-- Name: finance_transaction_splits finance_transaction_splits_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transaction_splits_update ON public.finance_transaction_splits FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.finance_transactions t
  WHERE ((t.id = finance_transaction_splits.transaction_id) AND ((t.user_id = auth.uid()) OR public.finance_shares_household(t.user_id, 'editar'::text)))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.finance_transactions t
  WHERE ((t.id = finance_transaction_splits.transaction_id) AND ((t.user_id = auth.uid()) OR public.finance_shares_household(t.user_id, 'editar'::text))))));


--
-- Name: finance_transaction_tags; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_transaction_tags ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_transaction_tags finance_transaction_tags_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transaction_tags_delete ON public.finance_transaction_tags FOR DELETE TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.finance_transactions t
  WHERE ((t.id = finance_transaction_tags.transaction_id) AND ((t.user_id = auth.uid()) OR public.finance_shares_household(t.user_id, 'editar'::text))))));


--
-- Name: finance_transaction_tags finance_transaction_tags_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transaction_tags_insert ON public.finance_transaction_tags FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM public.finance_transactions t
  WHERE ((t.id = finance_transaction_tags.transaction_id) AND ((t.user_id = auth.uid()) OR public.finance_shares_household(t.user_id, 'editar'::text))))));


--
-- Name: finance_transaction_tags finance_transaction_tags_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transaction_tags_select ON public.finance_transaction_tags FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.finance_transactions t
  WHERE ((t.id = finance_transaction_tags.transaction_id) AND ((t.user_id = auth.uid()) OR public.finance_shares_household(t.user_id, 'ver'::text))))));


--
-- Name: finance_transaction_tags finance_transaction_tags_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transaction_tags_update ON public.finance_transaction_tags FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.finance_transactions t
  WHERE ((t.id = finance_transaction_tags.transaction_id) AND ((t.user_id = auth.uid()) OR public.finance_shares_household(t.user_id, 'editar'::text)))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.finance_transactions t
  WHERE ((t.id = finance_transaction_tags.transaction_id) AND ((t.user_id = auth.uid()) OR public.finance_shares_household(t.user_id, 'editar'::text))))));


--
-- Name: finance_transactions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_transactions ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_transactions finance_transactions_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transactions_delete ON public.finance_transactions FOR DELETE TO authenticated USING (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'editar'::text)));


--
-- Name: finance_transactions finance_transactions_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transactions_insert ON public.finance_transactions FOR INSERT TO authenticated WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_transactions finance_transactions_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transactions_select ON public.finance_transactions FOR SELECT TO authenticated USING (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'ver'::text)));


--
-- Name: finance_transactions finance_transactions_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_transactions_update ON public.finance_transactions FOR UPDATE TO authenticated USING (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'editar'::text))) WITH CHECK (((user_id = auth.uid()) OR public.finance_shares_household(user_id, 'editar'::text)));


--
-- Name: finance_trips; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_trips ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_trips finance_trips_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_trips_own ON public.finance_trips TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: finance_user_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.finance_user_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: finance_user_settings finance_user_settings_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY finance_user_settings_own ON public.finance_user_settings TO authenticated USING ((user_id = auth.uid())) WITH CHECK ((user_id = auth.uid()));


--
-- Name: inventory_movements; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;

--
-- Name: inventory_transfers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inventory_transfers ENABLE ROW LEVEL SECURITY;

--
-- Name: quiniela_push_subscriptions jugador actualiza su suscripcion; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "jugador actualiza su suscripcion" ON public.quiniela_push_subscriptions FOR UPDATE TO authenticated, anon USING (true) WITH CHECK (true);


--
-- Name: quiniela_push_subscriptions jugador inserta su suscripcion; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "jugador inserta su suscripcion" ON public.quiniela_push_subscriptions FOR INSERT TO authenticated, anon WITH CHECK (true);


--
-- Name: inventory_movements movements_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY movements_select_owner ON public.inventory_movements FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: online_order_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.online_order_items ENABLE ROW LEVEL SECURITY;

--
-- Name: online_order_items online_order_items_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY online_order_items_select ON public.online_order_items FOR SELECT TO authenticated USING (( SELECT private.has_business_access(online_order_items.business_id) AS has_business_access));


--
-- Name: online_order_payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.online_order_payments ENABLE ROW LEVEL SECURITY;

--
-- Name: online_order_payments online_order_payments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY online_order_payments_select ON public.online_order_payments FOR SELECT TO authenticated USING (( SELECT private.has_business_access(online_order_payments.business_id) AS has_business_access));


--
-- Name: online_orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.online_orders ENABLE ROW LEVEL SECURITY;

--
-- Name: online_orders online_orders_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY online_orders_select ON public.online_orders FOR SELECT TO authenticated USING (( SELECT private.has_business_access(online_orders.business_id) AS has_business_access));


--
-- Name: payment_methods; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.payment_methods ENABLE ROW LEVEL SECURITY;

--
-- Name: payment_methods payment_methods_insert_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY payment_methods_insert_owner ON public.payment_methods FOR INSERT TO authenticated WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: payment_methods payment_methods_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY payment_methods_select ON public.payment_methods FOR SELECT TO authenticated USING ((( SELECT private.has_business_access(payment_methods.business_id) AS has_business_access) AND (is_active OR ( SELECT private.is_owner() AS is_owner))));


--
-- Name: payment_methods payment_methods_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY payment_methods_update_owner ON public.payment_methods FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: product_variants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.product_variants ENABLE ROW LEVEL SECURITY;

--
-- Name: products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

--
-- Name: products products_insert_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY products_insert_owner ON public.products FOR INSERT TO authenticated WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: products products_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY products_select ON public.products FOR SELECT TO authenticated USING ((( SELECT private.has_business_access(products.business_id) AS has_business_access) AND (is_active OR ( SELECT private.is_owner() AS is_owner))));


--
-- Name: products products_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY products_update_owner ON public.products FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: profiles profiles_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_select ON public.profiles FOR SELECT TO authenticated USING (((id = ( SELECT auth.uid() AS uid)) OR ( SELECT private.is_owner() AS is_owner)));


--
-- Name: profiles profiles_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY profiles_update_owner ON public.profiles FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: quiniela_matches public read matches; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read matches" ON public.quiniela_matches FOR SELECT USING (true);


--
-- Name: quiniela_participants public read participants; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read participants" ON public.quiniela_participants FOR SELECT USING (true);


--
-- Name: quiniela_picks public read picks; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read picks" ON public.quiniela_picks FOR SELECT USING (true);


--
-- Name: quiniela_publications public read publications; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read publications" ON public.quiniela_publications FOR SELECT USING (true);


--
-- Name: quiniela_rounds public read rounds; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "public read rounds" ON public.quiniela_rounds FOR SELECT USING (true);


--
-- Name: purchase_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.purchase_items ENABLE ROW LEVEL SECURITY;

--
-- Name: purchase_items purchase_items_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY purchase_items_select_owner ON public.purchase_items FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: purchases; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;

--
-- Name: purchases purchases_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY purchases_select_owner ON public.purchases FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: quiniela_matches; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.quiniela_matches ENABLE ROW LEVEL SECURITY;

--
-- Name: quiniela_matches quiniela_matches_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_matches_admin ON public.quiniela_matches TO authenticated USING (true) WITH CHECK (true);


--
-- Name: quiniela_matches quiniela_matches_public_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_matches_public_read ON public.quiniela_matches FOR SELECT TO authenticated, anon USING (true);


--
-- Name: quiniela_participants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.quiniela_participants ENABLE ROW LEVEL SECURITY;

--
-- Name: quiniela_participants quiniela_participants_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_participants_admin ON public.quiniela_participants TO authenticated USING (true) WITH CHECK (true);


--
-- Name: quiniela_participants quiniela_participants_public_join; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_participants_public_join ON public.quiniela_participants FOR INSERT TO anon WITH CHECK (true);


--
-- Name: quiniela_participants quiniela_participants_public_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_participants_public_read ON public.quiniela_participants FOR SELECT TO authenticated, anon USING (true);


--
-- Name: quiniela_participants quiniela_participants_public_submit; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_participants_public_submit ON public.quiniela_participants FOR UPDATE TO anon USING ((submitted_at IS NULL)) WITH CHECK ((submitted_at IS NOT NULL));


--
-- Name: quiniela_picks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.quiniela_picks ENABLE ROW LEVEL SECURITY;

--
-- Name: quiniela_picks quiniela_picks_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_picks_admin ON public.quiniela_picks TO authenticated USING (true) WITH CHECK (true);


--
-- Name: quiniela_picks quiniela_picks_public_pick; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_picks_public_pick ON public.quiniela_picks FOR INSERT TO anon WITH CHECK (true);


--
-- Name: quiniela_picks quiniela_picks_public_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_picks_public_read ON public.quiniela_picks FOR SELECT TO authenticated, anon USING (true);


--
-- Name: quiniela_picks quiniela_picks_public_repick; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_picks_public_repick ON public.quiniela_picks FOR UPDATE TO anon USING (true) WITH CHECK (true);


--
-- Name: quiniela_publications; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.quiniela_publications ENABLE ROW LEVEL SECURITY;

--
-- Name: quiniela_publications quiniela_publications_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_publications_admin ON public.quiniela_publications TO authenticated USING (true) WITH CHECK (true);


--
-- Name: quiniela_publications quiniela_publications_public_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_publications_public_read ON public.quiniela_publications FOR SELECT TO authenticated, anon USING (true);


--
-- Name: quiniela_push_subscriptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.quiniela_push_subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: quiniela_push_tokens; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.quiniela_push_tokens ENABLE ROW LEVEL SECURITY;

--
-- Name: quiniela_push_tokens quiniela_push_tokens_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_push_tokens_delete ON public.quiniela_push_tokens FOR DELETE TO authenticated USING (true);


--
-- Name: quiniela_push_tokens quiniela_push_tokens_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_push_tokens_insert ON public.quiniela_push_tokens FOR INSERT TO authenticated WITH CHECK (true);


--
-- Name: quiniela_push_tokens quiniela_push_tokens_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_push_tokens_select ON public.quiniela_push_tokens FOR SELECT TO authenticated USING (true);


--
-- Name: quiniela_push_tokens quiniela_push_tokens_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_push_tokens_update ON public.quiniela_push_tokens FOR UPDATE TO authenticated USING (true) WITH CHECK (true);


--
-- Name: quiniela_rounds; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.quiniela_rounds ENABLE ROW LEVEL SECURITY;

--
-- Name: quiniela_rounds quiniela_rounds_admin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_rounds_admin ON public.quiniela_rounds TO authenticated USING (true) WITH CHECK (true);


--
-- Name: quiniela_rounds quiniela_rounds_public_read; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY quiniela_rounds_public_read ON public.quiniela_rounds FOR SELECT TO authenticated, anon USING (true);


--
-- Name: sale_exchange_payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sale_exchange_payments ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_exchange_payments sale_exchange_payments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_exchange_payments_select ON public.sale_exchange_payments FOR SELECT TO authenticated USING ((( SELECT private.is_owner() AS is_owner) OR (EXISTS ( SELECT 1
   FROM public.sale_exchanges e
  WHERE ((e.id = sale_exchange_payments.exchange_id) AND ( SELECT private.has_branch_access(e.branch_id) AS has_branch_access))))));


--
-- Name: sale_exchanges; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sale_exchanges ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_exchanges sale_exchanges_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_exchanges_select ON public.sale_exchanges FOR SELECT TO authenticated USING ((( SELECT private.is_owner() AS is_owner) OR ((cashier_id = ( SELECT auth.uid() AS uid)) AND ( SELECT private.has_branch_access(sale_exchanges.branch_id) AS has_branch_access))));


--
-- Name: sale_item_costs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sale_item_costs ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_item_costs sale_item_costs_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_item_costs_select_owner ON public.sale_item_costs FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: sale_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_items sale_items_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_items_select ON public.sale_items FOR SELECT TO authenticated USING ((( SELECT private.is_owner() AS is_owner) OR (EXISTS ( SELECT 1
   FROM public.sales s
  WHERE ((s.id = sale_items.sale_id) AND ( SELECT private.has_branch_access(s.branch_id) AS has_branch_access))))));


--
-- Name: sale_payments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sale_payments ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_payments sale_payments_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_payments_select ON public.sale_payments FOR SELECT TO authenticated USING ((( SELECT private.is_owner() AS is_owner) OR (EXISTS ( SELECT 1
   FROM public.sales s
  WHERE ((s.id = sale_payments.sale_id) AND ( SELECT private.has_branch_access(s.branch_id) AS has_branch_access))))));


--
-- Name: sale_return_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sale_return_items ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_return_items sale_return_items_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_return_items_select_owner ON public.sale_return_items FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: sale_returns; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sale_returns ENABLE ROW LEVEL SECURITY;

--
-- Name: sale_returns sale_returns_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sale_returns_select_owner ON public.sale_returns FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: sales; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;

--
-- Name: sales sales_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY sales_select ON public.sales FOR SELECT TO authenticated USING ((( SELECT private.is_owner() AS is_owner) OR ((cashier_id = ( SELECT auth.uid() AS uid)) AND ( SELECT private.has_branch_access(sales.branch_id) AS has_branch_access))));


--
-- Name: stock_levels; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.stock_levels ENABLE ROW LEVEL SECURITY;

--
-- Name: stock_levels stock_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY stock_select ON public.stock_levels FOR SELECT TO authenticated USING (( SELECT private.has_branch_access(stock_levels.branch_id) AS has_branch_access));


--
-- Name: suppliers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;

--
-- Name: suppliers suppliers_insert_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY suppliers_insert_owner ON public.suppliers FOR INSERT TO authenticated WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: suppliers suppliers_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY suppliers_select_owner ON public.suppliers FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: suppliers suppliers_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY suppliers_update_owner ON public.suppliers FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: inventory_transfers transfers_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY transfers_select_owner ON public.inventory_transfers FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: variant_costs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.variant_costs ENABLE ROW LEVEL SECURITY;

--
-- Name: variant_costs variant_costs_insert_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY variant_costs_insert_owner ON public.variant_costs FOR INSERT TO authenticated WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: variant_costs variant_costs_select_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY variant_costs_select_owner ON public.variant_costs FOR SELECT TO authenticated USING (( SELECT private.is_owner() AS is_owner));


--
-- Name: variant_costs variant_costs_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY variant_costs_update_owner ON public.variant_costs FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: product_variants variants_insert_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY variants_insert_owner ON public.product_variants FOR INSERT TO authenticated WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- Name: product_variants variants_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY variants_select ON public.product_variants FOR SELECT TO authenticated USING ((( SELECT private.has_business_access(product_variants.business_id) AS has_business_access) AND (is_active OR ( SELECT private.is_owner() AS is_owner))));


--
-- Name: product_variants variants_update_owner; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY variants_update_owner ON public.product_variants FOR UPDATE TO authenticated USING (( SELECT private.is_owner() AS is_owner)) WITH CHECK (( SELECT private.is_owner() AS is_owner));


--
-- PostgreSQL database dump complete
--


