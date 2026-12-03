-- MODAS SOPHIE POS | Migración 0017: anular compra revierte también los costos (AUD-04)
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta nueva,
-- pega todo este archivo y pulsa Run. No borra ningún dato existente.
--
-- Qué corrige:
-- Antes, void_purchase solo revertía el stock: el último costo registrado
-- seguía vigente aunque viniera de la compra anulada, así que los márgenes
-- de las ventas siguientes se calculaban con un costo que ya no correspondía.
--
-- Ahora, por cada artículo de la compra anulada, el costo vuelve al de la
-- compra vigente más reciente de esa variante (por fecha de registro, que es
-- el orden en que las compras fijan el costo). Si la compra anulada no era
-- la última, el costo no cambia: la compra vigente más reciente sigue
-- mandando. Si la variante no tiene ninguna otra compra vigente, el costo
-- se deja como está (pudo haberse fijado a mano en Editar variante y no hay
-- forma de saber cuál era antes); ese caso queda registrado en la auditoría
-- de la anulación (costs_kept) y el cambio de costo queda auditado por el
-- trigger de variant_costs.
--
-- Límite conocido: la tabla purchases no guarda si la compra se registró
-- con "actualizar costos" desactivado, así que si la compra vigente más
-- reciente se registró así, su costo unitario se toma como vigente aunque
-- esa compra no lo haya fijado. En la práctica el interruptor viene
-- activado por defecto. Si la anulación falla por falta de stock, no cambia
-- nada: todo se revierte en la misma transacción.

create or replace function public.void_purchase(p_purchase uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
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
    -- AUD-04: revertir el costo al de la compra vigente más reciente de la variante.
    -- El costo lo fija la última compra REGISTRADA (created_at), no la fecha de compra.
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
revoke all on function public.void_purchase(uuid) from public, anon;
grant execute on function public.void_purchase(uuid) to authenticated;
