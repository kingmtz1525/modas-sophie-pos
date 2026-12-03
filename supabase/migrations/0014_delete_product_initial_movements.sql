-- MODAS SOPHIE POS | Migración 0014: delete_product debe borrar los movimientos 'initial' (AUD-25)
--
-- La segunda auditoría (2026-12-02) encontró que la corrección de AUD-25 en la
-- migración 0010 quedó incompleta: delete_product ya no bloquea por los
-- movimientos 'initial' que se crean al dar de alta una variante con stock,
-- pero tampoco los borra, y la FK inventory_movements_variant_id_business_id_fkey
-- es ON DELETE RESTRICT. El borrado de un producto con stock pasaba el chequeo
-- y luego fallaba con error 23503 al borrar las variantes.
--
-- Esta migración reescribe delete_product con una sola línea más: borrar los
-- movimientos de inventario de las variantes antes de borrarlas. A esa altura
-- solo pueden existir movimientos 'initial', porque el chequeo de arriba
-- bloquea la eliminación si hay cualquier otro tipo (compras, ventas, ajustes,
-- traspasos). No cambia ningún chequeo ni el resto de la lógica.

create or replace function public.delete_product(p_business uuid, p_product uuid)
returns void language plpgsql security definer set search_path = '' as $$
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
  if exists (select 1 from public.inventory_movements where variant_id = any(v_ids) and business_id = p_business
             and movement_type <> 'initial') then
    raise exception 'Este producto ya tiene movimientos de inventario y no se puede eliminar. Desactívalo para que ya no se venda.';
  end if;
  if exists (select 1 from public.inventory_transfers where variant_id = any(v_ids) and business_id = p_business) then
    raise exception 'Este producto ya tiene traspasos registrados y no se puede eliminar. Desactívalo para que ya no se venda.';
  end if;
  delete from public.variant_costs where variant_id = any(v_ids) and business_id = p_business;
  delete from public.stock_levels where variant_id = any(v_ids) and business_id = p_business;
  -- A esta altura solo pueden existir movimientos 'initial': se borran para que
  -- la FK RESTRICT de inventory_movements no impida borrar las variantes.
  delete from public.inventory_movements where variant_id = any(v_ids) and business_id = p_business;
  delete from public.product_variants where product_id = p_product and business_id = p_business;
  delete from public.products where id = p_product and business_id = p_business;
  perform private.audit('delete_product', 'products', p_product, p_business, null,
    jsonb_build_object('name', v_name, 'variants', coalesce(array_length(v_ids, 1), 0)));
end;
$$;
revoke all on function public.delete_product(uuid, uuid) from public, anon;
grant execute on function public.delete_product(uuid, uuid) to authenticated;
