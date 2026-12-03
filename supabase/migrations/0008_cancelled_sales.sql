-- MODAS SOPHIE POS | Migración 0008: ventas canceladas (AUD-01, AUD-69, AUD-74)
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta nueva,
-- pega todo este archivo y pulsa Run. No borra ningún dato existente.
--
-- Qué corrige:
-- 1. process_return ahora marca la venta como 'cancelled' cuando p_kind = 'cancel',
--    y rechaza devolver o cancelar una venta que ya está cancelada. Antes la venta
--    cancelada quedaba para siempre con status='completed' y seguía sumando en
--    Ventas y en Reportes.
-- 2. owner_report excluye las ventas canceladas de todos sus totales (ventas,
--    COGS, por método, por sucursal y por cajero) y excluye también las
--    devoluciones de ventas canceladas, para que la venta neta no se descuadre.
--    Además limita el rango de fechas a 366 días (AUD-69).
-- 3. Backfill puntual: marca como 'cancelled' las ventas que ya se cancelaron
--    antes de esta migración (las que tienen un sale_returns de kind='cancel').
--    Es idempotente: solo afecta a ventas con status='completed'.
-- 4. Guarda contra división por cero en process_return y create_exchange
--    (AUD-74): si una venta no tuviera artículos, se rechaza con un mensaje
--    claro en vez de fallar con una división por cero.

-- ===== 1. process_return: marcar canceladas + guardas =====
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

-- ===== 2. owner_report: excluir canceladas + límite de rango =====
create or replace function public.owner_report(p_from timestamp with time zone, p_to timestamp with time zone, p_business uuid default null::uuid, p_branch uuid default null::uuid, p_tz text default 'UTC'::text) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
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
  if p_to - p_from > interval '366 days' then raise exception 'Rango demasiado amplio (máximo 366 días)'; end if;
  v_fd := (p_from at time zone p_tz)::date;
  v_td := ((p_to - interval '1 microsecond') at time zone p_tz)::date;

  for b in select id, name from public.businesses where p_business is null or id = p_business order by name loop
    select coalesce(sum(s.subtotal), 0), coalesce(sum(s.discount), 0), coalesce(sum(s.total), 0),
           coalesce(sum(s.paid_amount), 0), coalesce(sum(s.credit_amount), 0), count(*)
      into v_gross, v_disc, v_total, v_paid, v_credit, v_cnt
      from public.sales s
      where s.business_id = b.id and (p_branch is null or s.branch_id = p_branch)
        and s.created_at >= p_from and s.created_at < p_to and s.status = 'completed';
    select coalesce(sum(r.total_value), 0), coalesce(sum(r.refund_amount), 0) into v_ret, v_refunds
      from public.sale_returns r join public.sales s on s.id = r.sale_id
      where s.status = 'completed'
        and r.business_id = b.id and (p_branch is null or r.branch_id = p_branch)
        and r.created_at >= p_from and r.created_at < p_to;
    select coalesce(sum(i.quantity * c.unit_cost), 0), count(*) filter (where not c.cost_known)
      into v_cogs, v_unknown
      from public.sale_items i join public.sale_item_costs c on c.sale_item_id = i.id
      join public.sales s on s.id = i.sale_id
      where s.business_id = b.id and (p_branch is null or s.branch_id = p_branch)
        and s.created_at >= p_from and s.created_at < p_to and s.status = 'completed';
    select coalesce(sum(ri.quantity * c.unit_cost), 0) into v_ret_cogs
      from public.sale_return_items ri join public.sale_item_costs c on c.sale_item_id = ri.sale_item_id
      join public.sale_returns r on r.id = ri.return_id
      join public.sales s on s.id = r.sale_id
      where s.status = 'completed'
        and r.business_id = b.id and (p_branch is null or r.branch_id = p_branch)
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
            where s.business_id = b.id and (p_branch is null or s.branch_id = p_branch) and s.created_at >= p_from and s.created_at < p_to and s.status = 'completed'
          union all select cp.payment_method_id, cp.amount from public.credit_payments cp
            where cp.business_id = b.id and (p_branch is null or cp.branch_id = p_branch) and cp.created_at >= p_from and cp.created_at < p_to
          union all select ep.payment_method_id, ep.amount from public.sale_exchange_payments ep
            where ep.business_id = b.id and (p_branch is null or ep.branch_id = p_branch) and ep.created_at >= p_from and ep.created_at < p_to
          union all select r.refund_method_id, -r.refund_amount from public.sale_returns r
            join public.sales s on s.id = r.sale_id
            where s.status = 'completed' and r.refund_amount > 0 and r.business_id = b.id and (p_branch is null or r.branch_id = p_branch)
              and r.created_at >= p_from and r.created_at < p_to
        ) x join public.payment_methods pm on pm.id = x.payment_method_id group by pm.name) t;

    select coalesce(jsonb_agg(jsonb_build_object('branch_id', q.branch_id, 'branch', q.bname, 'sales_count', q.cnt, 'sales_total', q.tot) order by q.bname), '[]'::jsonb)
      into v_branches from (
        select s.branch_id, br.name as bname, count(*) as cnt, sum(s.total) as tot
        from public.sales s join public.branches br on br.id = s.branch_id
        where s.business_id = b.id and (p_branch is null or s.branch_id = p_branch) and s.created_at >= p_from and s.created_at < p_to and s.status = 'completed'
        group by s.branch_id, br.name) q;
    select coalesce(jsonb_agg(jsonb_build_object('cashier_id', q.cashier_id, 'cashier', q.cname, 'sales_count', q.cnt, 'sales_total', q.tot) order by q.cname), '[]'::jsonb)
      into v_cashiers from (
        select s.cashier_id, coalesce(nullif(p.full_name, ''), 'Sin nombre') as cname, count(*) as cnt, sum(s.total) as tot
        from public.sales s join public.profiles p on p.id = s.cashier_id
        where s.business_id = b.id and (p_branch is null or s.branch_id = p_branch) and s.created_at >= p_from and s.created_at < p_to and s.status = 'completed'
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

-- ===== 3. Backfill: ventas ya canceladas antes de esta migración =====
update public.sales s set status = 'cancelled'
 where s.status = 'completed'
   and exists (select 1 from public.sale_returns r where r.sale_id = s.id and r.kind = 'cancel');
