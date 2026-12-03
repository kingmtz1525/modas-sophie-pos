-- MODAS SOPHIE POS | Migración 0011: anular compras y corregir/eliminar gastos (AUD-04)
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta nueva,
-- pega todo este archivo y pulsa Run. No borra ningún dato existente.
--
-- Qué corrige:
-- Antes, una compra o un gasto registrado con un error no se podía corregir ni
-- eliminar: no había forma de deshacerlo sin tocar la base de datos a mano.
--
-- 1. void_purchase: anula una compra (solo dueño). Revierte el stock de cada
--    artículo con movimientos de tipo 'adjustment' (el CHECK de la tabla no
--    admite otro tipo) y marca la compra como 'voided'. Si el stock ya se
--    vendió y no alcanza para revertir, la anulación falla entera sin dejar
--    nada a medias. Los costos de variante NO se revierten: el último costo
--    registrado sigue vigente (queda documentado en la auditoría).
-- 2. update_expense: corrige concepto, importe o fecha de un gasto (solo
--    dueño). Si el gasto salió de una caja, actualiza también su movimiento
--    de caja para que el corte siga cuadrando.
-- 3. delete_expense: elimina un gasto (solo dueño). Si salió de una caja,
--    elimina también su movimiento de caja (primero el gasto y luego el
--    movimiento, por la clave foránea RESTRICT).

alter table public.purchases
  add column if not exists status text not null default 'completed'
  check (status in ('completed', 'voided'));

create or replace function public.void_purchase(p_purchase uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid());
  p public.purchases%rowtype;
  it record;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select * into p from public.purchases where id = p_purchase for update;
  if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if p.status = 'voided' then raise exception 'La compra ya está anulada'; end if;
  for it in select * from public.purchase_items where purchase_id = p_purchase order by variant_id loop
    perform private.apply_stock_movement(p.branch_id, it.variant_id, -it.quantity, 'adjustment',
      left('Anulación de compra ' || coalesce(nullif(p.invoice_ref, ''), '#' || p.id::text), 300), null, v_uid, null);
  end loop;
  update public.purchases set status = 'voided' where id = p_purchase;
  perform private.audit('void_purchase', 'purchases', p_purchase, p.business_id, p.branch_id,
    jsonb_build_object('total', p.total, 'ref', p.invoice_ref, 'supplier_id', p.supplier_id));
end;
$$;
revoke all on function public.void_purchase(uuid) from public, anon;
grant execute on function public.void_purchase(uuid) to authenticated;

create or replace function public.update_expense(p_expense uuid, p_concept text, p_amount numeric, p_date date) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid());
  e public.expenses%rowtype;
  v_amt numeric;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select * into e from public.expenses where id = p_expense for update;
  if not found then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  v_amt := round(coalesce(p_amount, 0), 2);
  if v_amt <= 0 or v_amt > 1000000000 then raise exception 'Importe no válido'; end if;
  if p_concept is null or length(trim(p_concept)) not between 1 and 200 then raise exception 'Concepto no válido'; end if;
  if p_date is null then raise exception 'Fecha no válida'; end if;
  if e.cash_movement_id is not null then
    update public.cash_movements set amount = v_amt, note = trim(p_concept)
      where id = e.cash_movement_id;
  end if;
  update public.expenses set concept = trim(p_concept), amount = v_amt, expense_date = p_date
    where id = p_expense;
  perform private.audit('update_expense', 'expenses', p_expense, e.business_id, e.branch_id,
    jsonb_build_object('old_concept', e.concept, 'old_amount', e.amount, 'old_date', e.expense_date,
                       'new_concept', trim(p_concept), 'new_amount', v_amt, 'new_date', p_date));
end;
$$;
revoke all on function public.update_expense(uuid, text, numeric, date) from public, anon;
grant execute on function public.update_expense(uuid, text, numeric, date) to authenticated;

create or replace function public.delete_expense(p_expense uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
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
  perform private.audit('delete_expense', 'expenses', p_expense, e.business_id, e.branch_id,
    jsonb_build_object('concept', e.concept, 'amount', e.amount, 'date', e.expense_date));
end;
$$;
revoke all on function public.delete_expense(uuid) from public, anon;
grant execute on function public.delete_expense(uuid) to authenticated;
