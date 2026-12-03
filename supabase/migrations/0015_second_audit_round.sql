-- MODAS SOPHIE POS | Migración 0015: ronda de la segunda auditoría
-- (AUD-03, AUD-36, AUD-39)
--
-- 1. AUD-03: las ediciones directas de categorías y clientes no dejaban
--    rastro en Auditoría (solo las vías RPC auditaban). Se añaden los
--    triggers audit_categories y audit_customers con la misma función
--    private.audit_row_change() que ya usan las demás tablas.
-- 2. AUD-36: el crédito de un cliente desactivado era invisible para el
--    cajero porque v_credits_pending (y v_credits_paid) hacían INNER JOIN
--    con customers y la RLS oculta los clientes desactivados a no-dueños.
--    Con LEFT JOIN el crédito sigue apareciendo (nombre/teléfono en null).
-- 3. AUD-39: cash_session_summary y close_cash_session devolvían el
--    efectivo esperado y la diferencia a cualquiera que viera la caja.
--    Ahora solo el dueño los recibe; para los demás vienen en null y la
--    app oculta esas filas. La base sigue guardando expected_amount y
--    difference en la sesión (el dueño los puede consultar después).

-- ===== 1. AUD-03: triggers de auditoría en categorías y clientes =====
drop trigger if exists audit_categories on public.categories;
create trigger audit_categories after insert or update on public.categories
  for each row execute function private.audit_row_change();
drop trigger if exists audit_customers on public.customers;
create trigger audit_customers after insert or update on public.customers
  for each row execute function private.audit_row_change();

-- ===== 2. AUD-36: créditos visibles aunque el cliente esté desactivado =====
create or replace view public.v_credits_pending with (security_invoker = true) as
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
     left join public.customers c on ((c.id = cr.customer_id)))
     left join public.sales sa on ((sa.id = cr.sale_id)))
  where (cr.status = 'open'::text);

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
     left join public.customers c on ((c.id = cr.customer_id)))
     left join public.sales sa on ((sa.id = cr.sale_id)))
  where (cr.status = 'paid'::text);

-- ===== 3. AUD-39: efectivo esperado y diferencia solo para el dueño =====
create or replace function public.cash_session_summary(p_session uuid) returns jsonb
    language plpgsql security definer
    set search_path to ''
    as $$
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
  if not private.is_owner() then
    t := t - 'expected';
    return t || jsonb_build_object('status', 'closed', 'counted', round(p_counted, 2), 'difference', null);
  end if;
  return t || jsonb_build_object('status', 'closed', 'counted', round(p_counted, 2),
                                 'difference', round(p_counted, 2) - v_expected);
end;
$$;
