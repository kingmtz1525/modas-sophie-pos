-- MODAS SOPHIE POS | Migración 0024: el SKU es opcional (solo si el dueño quiere ponerlo)
--
-- La variante se distingue por su NOMBRE (talla · color); el código es solo
-- un dato extra. Por eso product_variants.sku pasa a aceptar NULL (sin
-- código). El UNIQUE (business_id, sku) permite varios NULL y el CHECK
-- vigente pasa con NULL, así que no se tocan. Nada cambia en los registros
-- que ya tienen SKU, y ventas, inventario, caja y créditos no usan el SKU
-- para identificar nada (usan el id de la variante).
alter table public.product_variants alter column sku drop not null;

-- create_product (0007): ya no exige SKU por variante; solo lo valida
-- (máx. 60) cuando viene uno, y el choque solo se rechaza si trae código.
create or replace function public.create_product(
  p_business uuid, p_branch uuid, p_name text, p_brand text, p_category uuid, p_new_category text,
  p_models text[], p_description text, p_variants jsonb,
  p_product uuid default null, p_key uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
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
revoke all on function public.create_product(uuid, uuid, text, text, uuid, text, text[], text, jsonb, uuid, uuid) from public, anon;
grant execute on function public.create_product(uuid, uuid, text, text, uuid, text, text[], text, jsonb, uuid, uuid) to authenticated;

-- update_variant (0023): el SKU también es opcional al editar; vacío se
-- guarda como NULL. El choque solo se rechaza si trae código (con NULL
-- nunca choca, porque lower(NULL) no iguala a nada).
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
  if v_sku is not null and length(v_sku) > 60 then raise exception 'El SKU no puede tener más de 60 caracteres'; end if;
  if p_price is null or p_price < 0 or p_price > 1000000000 then raise exception 'Precio no válido'; end if;
  if p_cost is not null and (p_cost < 0 or p_cost > 1000000000) then raise exception 'Costo no válido'; end if;
  if p_min is null or p_min < 0 then raise exception 'Mínimo no válido'; end if;
  select product_id into v_prod from public.product_variants where id = p_variant and business_id = p_business;
  if v_prod is null then raise exception 'Variante no encontrada'; end if;
  -- SKU único por negocio (sin distinguir mayúsculas): si trae código y
  -- choca con otra variante, se rechaza para que el dueño escriba otro;
  -- nunca se modifica solo. Sin código (NULL) nunca choca.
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
  -- La actualización queda auditada por el trigger audit_variants (y el costo
  -- por audit_variant_costs); no se audita aquí para no duplicar el registro.
  return v_sku;
end;
$$;
revoke all on function public.update_variant(uuid, uuid, text, text, text, numeric, numeric, integer, boolean) from public, anon;
grant execute on function public.update_variant(uuid, uuid, text, text, text, numeric, numeric, integer, boolean) to authenticated;
