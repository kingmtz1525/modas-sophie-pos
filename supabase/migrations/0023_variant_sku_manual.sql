-- MODAS SOPHIE POS | Migración 0023: el SKU lo escribe el dueño, nunca se genera solo
--
-- update_variant (AUD-73) agregaba -2, -3… al SKU cuando chocaba con otro:
-- el servidor modificaba solo el código que el dueño escribió. Ahora el
-- choque se rechaza con error para que el dueño escriba otro SKU.
-- create_product (0007) ya rechazaba el choque, no se toca.
create or replace function public.update_variant(
  p_business uuid, p_variant uuid, p_sku text, p_size text, p_color text,
  p_price numeric, p_cost numeric, p_min integer, p_active boolean
) returns text
    language plpgsql security definer
    set search_path to ''
    as $$
declare
  v_uid uuid := (select auth.uid());
  v_prod uuid; v_sku text := nullif(trim(p_sku), '');
begin
  if not private.is_owner() then raise exception 'Operación no permitida' using errcode = '42501'; end if;
  if v_sku is null or length(v_sku) > 60 then raise exception 'SKU no válido'; end if;
  if p_price is null or p_price < 0 or p_price > 1000000000 then raise exception 'Precio no válido'; end if;
  if p_cost is not null and (p_cost < 0 or p_cost > 1000000000) then raise exception 'Costo no válido'; end if;
  if p_min is null or p_min < 0 then raise exception 'Mínimo no válido'; end if;
  select product_id into v_prod from public.product_variants where id = p_variant and business_id = p_business;
  if v_prod is null then raise exception 'Variante no encontrada'; end if;
  -- SKU único por negocio (sin distinguir mayúsculas): si choca con otra
  -- variante, se rechaza para que el dueño escriba otro; nunca se modifica solo.
  if exists (select 1 from public.product_variants v where v.business_id = p_business and v.id <> p_variant and lower(v.sku) = lower(v_sku)) then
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
  -- La actualización queda auditada por el trigger audit_variants (y el costo
  -- por audit_variant_costs); no se audita aquí para no duplicar el registro.
  return v_sku;
end;
$$;
revoke all on function public.update_variant(uuid, uuid, text, text, text, numeric, numeric, integer, boolean) from public, anon;
grant execute on function public.update_variant(uuid, uuid, text, text, text, numeric, numeric, integer, boolean) to authenticated;
