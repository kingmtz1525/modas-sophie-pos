-- MODAS SOPHIE POS | Migración 0029: catálogo público en línea (fase 1, 2026-12-17)
--
-- César venderá solo en línea por el momento (los dos negocios). Esta
-- migración prepara la vitrina pública sin tocar la venta en local:
-- 1. products gana los campos de venta en línea: publicado, destacado,
--    precio en línea opcional (vacío = precio normal de cada variante) y
--    foto. Todo apagado/vacío por defecto: ningún producto se publica solo.
-- 2. Bucket público "product-photos" para las fotos; solo el dueño sube,
--    cambia o borra. La lectura es pública porque la foto se ve en la
--    tienda sin iniciar sesión.
-- 3. RPC pública get_public_catalog(slug): lo ÚNICO que un visitante sin
--    sesión puede leer. Devuelve el negocio, sus categorías con producto
--    publicado y los productos publicados y activos que tienen existencia,
--    con variantes activas con stock > 0 (sumado entre sucursales).
--    Nunca devuelve costos, SKU ni el stock exacto como tal: cada variante
--    trae availability ('low' si quedan 3 o menos, 'ok' si hay más) y
--    max_qty solo como tope para el carrito del visitante.
-- La RLS de products/product_variants no cambia: anon no lee las tablas
-- directo, solo esta función. No se borra ni se modifica ningún dato.

-- ===== 1. Campos de venta en línea en products =====
alter table public.products
  add column if not exists online_published boolean not null default false,
  add column if not exists online_featured boolean not null default false,
  add column if not exists online_price numeric(12,2),
  add column if not exists image_url text not null default '';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'products_online_price_check'
      and conrelid = 'public.products'::regclass
  ) then
    alter table public.products
      add constraint products_online_price_check
      check (online_price is null or online_price >= 0);
  end if;
end $$;

-- ===== 2. Bucket público de fotos de producto (solo el dueño escribe) =====
insert into storage.buckets (id, name, public)
values ('product-photos', 'product-photos', true)
on conflict (id) do update set public = true;

drop policy if exists "product_photos_public_read" on storage.objects;
create policy "product_photos_public_read" on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'product-photos');

drop policy if exists "product_photos_owner_insert" on storage.objects;
create policy "product_photos_owner_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'product-photos' and (select private.is_owner()));

drop policy if exists "product_photos_owner_update" on storage.objects;
create policy "product_photos_owner_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'product-photos' and (select private.is_owner()))
  with check (bucket_id = 'product-photos' and (select private.is_owner()));

drop policy if exists "product_photos_owner_delete" on storage.objects;
create policy "product_photos_owner_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'product-photos' and (select private.is_owner()));

-- ===== 3. Catálogo público por slug (única lectura para anon) =====
-- Devuelve NULL si el slug no existe o el negocio está inactivo, para que
-- la tienda distinga "negocio no encontrado" de "catálogo vacío".
create or replace function public.get_public_catalog(p_slug text)
returns jsonb
language sql stable security definer
set search_path to ''
as $$
  with biz as (
    select b.id, b.name, b.slug
    from public.businesses b
    where b.slug = lower(trim(coalesce(p_slug, ''))) and b.is_active
  ),
  vars as (
    select v.id, v.product_id, v.size, v.color,
           coalesce(p.online_price, v.sale_price) as price,
           coalesce(sum(s.quantity), 0)::integer as stock
    from biz b
    join public.products p
      on p.business_id = b.id and p.online_published and p.is_active
    join public.product_variants v
      on v.product_id = p.id and v.business_id = b.id and v.is_active
    left join public.stock_levels s on s.variant_id = v.id
    group by v.id, v.product_id, v.size, v.color, p.online_price, v.sale_price
    having coalesce(sum(s.quantity), 0) > 0
  ),
  prods as (
    select p.id, p.name, p.brand, p.description, p.compatible_models,
           p.image_url, p.online_featured, c.name as category,
           min(v.price) as price,
           jsonb_agg(
             jsonb_build_object(
               'id', v.id,
               'size', v.size,
               'color', v.color,
               'price', v.price,
               'availability', case when v.stock <= 3 then 'low' else 'ok' end,
               'max_qty', v.stock
             ) order by v.size, v.color
           ) as variants
    from biz b
    join public.products p
      on p.business_id = b.id and p.online_published and p.is_active
    join vars v on v.product_id = p.id
    left join public.categories c on c.id = p.category_id and c.is_active
    group by p.id, c.name
  )
  select case
    when not exists (select 1 from biz) then null
    else jsonb_build_object(
      'business', (select jsonb_build_object('name', name, 'slug', slug) from biz),
      'categories', coalesce((
        select jsonb_agg(cat order by cat)
        from (select distinct category as cat from prods where category is not null) x
      ), '[]'::jsonb),
      'products', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', id,
            'name', name,
            'brand', brand,
            'description', description,
            'compatible_models', compatible_models,
            'category', category,
            'image_url', image_url,
            'online_featured', online_featured,
            'price', price,
            'variants', variants
          ) order by online_featured desc, name
        )
        from prods
      ), '[]'::jsonb)
    )
  end;
$$;

revoke all on function public.get_public_catalog(text) from public;
grant execute on function public.get_public_catalog(text) to anon, authenticated;

-- ===== Verificación (correr aparte, no forma parte de la migración) =====
-- select column_name from information_schema.columns
--   where table_schema = 'public' and table_name = 'products'
--     and column_name like 'online%' or column_name = 'image_url';
--   Esperado: online_published, online_featured, online_price, image_url.
-- select id, public from storage.buckets where id = 'product-photos';
--   Esperado: public = true.
-- select public.get_public_catalog('modas-sophie');
--   Esperado: JSON con business/categories/products (products [] mientras
--   ningún producto esté publicado en línea).
-- select public.get_public_catalog('no-existe');
--   Esperado: NULL.
