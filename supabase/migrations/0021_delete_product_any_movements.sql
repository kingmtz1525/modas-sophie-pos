-- MODAS SOPHIE POS | Migración 0021: delete_product y delete_variant permiten
-- borrar productos/variantes con movimientos de inventario
--
-- Regla anterior (migraciones 0006/0012/0014): cualquier movimiento de inventario
-- distinto de 'initial' bloqueaba la eliminación. Eso dejaba sin poder borrar
-- productos que nunca se vendieron ni se compraron, solo porque se dieron de alta
-- con existencias o porque alguien ajustó su stock con el botón Stock
-- (movimiento 'adjustment').
--
-- Regla nueva: lo único que bloquea la eliminación es el historial de dinero o
-- de traspasos: ventas, cambios, compras y traspasos. Los movimientos de
-- inventario (alta inicial, ajustes) se borran junto con el producto/variante,
-- igual que ya se borraban sus costos y existencias. Las ventas y el dinero
-- siguen protegidos: un producto vendido o comprado NO se puede eliminar, solo
-- desactivar. Cada eliminación queda registrada en la auditoría.
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta
-- nueva, pega todo este archivo y pulsa Run. No borra ningún dato existente:
-- solo cambia la regla para los próximos borrados.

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
revoke all on function public.delete_product(uuid, uuid) from public, anon;
grant execute on function public.delete_product(uuid, uuid) to authenticated;

create or replace function public.delete_variant(p_business uuid, p_variant uuid) returns void
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid()); v_sku text;
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  select sku into v_sku from public.product_variants where id = p_variant and business_id = p_business;
  if v_sku is null then raise exception 'Variante no encontrada'; end if;
  -- Migración 0021: los movimientos de inventario ya no bloquean la eliminación
  -- de la variante; solo las ventas, las compras, los traspasos y los cambios.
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
revoke all on function public.delete_variant(uuid, uuid) from public, anon;
grant execute on function public.delete_variant(uuid, uuid) to authenticated;
