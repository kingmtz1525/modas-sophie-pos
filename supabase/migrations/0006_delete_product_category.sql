-- MODAS SOPHIE POS | Migración 0006: eliminar productos y categorías (solo dueño)
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta nueva,
-- pega todo este archivo y pulsa Run. No borra ningún dato existente.
--
-- Regla de seguridad: las ventas, compras, movimientos de inventario, traspasos y
-- cambios ya registrados NUNCA se borran. Por eso un producto que ya se vendió,
-- se compró o se movió no se puede eliminar: solo se puede desactivar para que ya
-- no se venda (casilla "Producto activo"). Un producto sin historial sí se borra
-- por completo: variantes, costos y existencias. Lo mismo con las categorías:
-- una categoría con productos no se puede eliminar hasta mover o eliminar esos
-- productos. Cada eliminación queda registrada en la auditoría.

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
  if exists (select 1 from public.inventory_movements where variant_id = any(v_ids) and business_id = p_business) then
    raise exception 'Este producto ya tiene movimientos de inventario y no se puede eliminar. Desactívalo para que ya no se venda.';
  end if;
  if exists (select 1 from public.inventory_transfers where variant_id = any(v_ids) and business_id = p_business) then
    raise exception 'Este producto ya tiene traspasos registrados y no se puede eliminar. Desactívalo para que ya no se venda.';
  end if;
  delete from public.variant_costs where variant_id = any(v_ids) and business_id = p_business;
  delete from public.stock_levels where variant_id = any(v_ids) and business_id = p_business;
  delete from public.product_variants where product_id = p_product and business_id = p_business;
  delete from public.products where id = p_product and business_id = p_business;
  perform private.audit('delete_product', 'products', p_product, p_business, null,
    jsonb_build_object('name', v_name, 'variants', coalesce(array_length(v_ids, 1), 0)));
end;
$$;
revoke all on function public.delete_product(uuid, uuid) from public, anon;
grant execute on function public.delete_product(uuid, uuid) to authenticated;

create or replace function public.delete_category(p_business uuid, p_category uuid)
returns void language plpgsql security definer set search_path = '' as $$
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
revoke all on function public.delete_category(uuid, uuid) from public, anon;
grant execute on function public.delete_category(uuid, uuid) to authenticated;
