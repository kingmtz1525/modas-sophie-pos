-- MODAS SOPHIE POS | Migración 0034: pagos y confianza (fase 4, 2026-12-18)
--
-- 1. business_payment_info: datos para que el cliente mande su anticipo
--    (banco, titular, CLABE, tarjeta, link de pago, instrucciones). OJO:
--    lo que César capture aquí se muestra PÚBLICO en la tienda en línea y
--    en el pedido confirmado; es su decisión, igual que la tarjeta que ya
--    publica en la quiniela. Nace vacío: sin datos, la tienda dice que los
--    datos del anticipo se pasan por WhatsApp.
-- 2. get_public_catalog incluye payment_info (solo campos no vacíos).
-- 3. get_order_status(folio, teléfono): seguimiento público del pedido.
--    Exige folio exacto + WhatsApp de 10 dígitos del pedido; sin
--    coincidencia devuelve null. No expone dirección completa ni datos
--    de otros pedidos.

-- ===== 1. Datos de pago por negocio =====
create table if not exists public.business_payment_info (
  business_id uuid primary key references public.businesses(id) on delete restrict,
  bank_name text not null default '' check (length(bank_name) <= 80),
  account_holder text not null default '' check (length(account_holder) <= 120),
  clabe text not null default '' check (clabe = '' or clabe ~ '^[0-9]{18}$'),
  card_number text not null default '' check (card_number = '' or card_number ~ '^[0-9]{16}$'),
  payment_link text not null default ''
    check (payment_link = '' or (payment_link like 'https://%' and length(payment_link) <= 500)),
  instructions text not null default '' check (length(instructions) <= 500),
  updated_at timestamptz not null default now()
);

alter table public.business_payment_info enable row level security;
revoke all on public.business_payment_info from anon, authenticated;
grant select on public.business_payment_info to authenticated;
drop policy if exists business_payment_info_select on public.business_payment_info;
create policy business_payment_info_select on public.business_payment_info
  for select to authenticated
  using ((select private.has_business_access(business_id)));

-- Semillas vacías para cada negocio existente.
insert into public.business_payment_info (business_id)
select id from public.businesses
on conflict (business_id) do nothing;

-- Guardar datos de pago: solo dueño. Normaliza CLABE/tarjeta a dígitos.
create or replace function public.save_payment_info(
  p_business uuid, p_bank_name text default '', p_account_holder text default '',
  p_clabe text default '', p_card_number text default '',
  p_payment_link text default '', p_instructions text default '')
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  v_clabe text := regexp_replace(coalesce(p_clabe, ''), '[^0-9]', '', 'g');
  v_card text := regexp_replace(coalesce(p_card_number, ''), '[^0-9]', '', 'g');
  v_link text := trim(coalesce(p_payment_link, ''));
  r public.business_payment_info%rowtype;
begin
  if (select auth.uid()) is null or not private.is_owner()
     or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if v_clabe <> '' and v_clabe !~ '^[0-9]{18}$' then
    raise exception 'La CLABE debe tener 18 dígitos';
  end if;
  if v_card <> '' and v_card !~ '^[0-9]{16}$' then
    raise exception 'El número de tarjeta debe tener 16 dígitos';
  end if;
  if v_link <> '' and (v_link !~ '^https://[^[:space:]]+$' or length(v_link) > 500) then
    raise exception 'El link de pago debe empezar con https://';
  end if;
  insert into public.business_payment_info
    (business_id, bank_name, account_holder, clabe, card_number,
     payment_link, instructions, updated_at)
  values (p_business, left(trim(coalesce(p_bank_name, '')), 80),
          left(trim(coalesce(p_account_holder, '')), 120), v_clabe, v_card,
          v_link, left(trim(coalesce(p_instructions, '')), 500), now())
  on conflict (business_id) do update
    set bank_name = excluded.bank_name,
        account_holder = excluded.account_holder,
        clabe = excluded.clabe,
        card_number = excluded.card_number,
        payment_link = excluded.payment_link,
        instructions = excluded.instructions,
        updated_at = now()
  returning * into r;
  -- La auditoría no guarda CLABE ni tarjeta completas, solo qué campos hay.
  perform private.audit('payment_info_save', 'business_payment_info', r.business_id,
    p_business, null,
    jsonb_build_object('bank_name', r.bank_name,
      'has_clabe', r.clabe <> '', 'has_card', r.card_number <> '',
      'has_link', r.payment_link <> ''));
  return jsonb_build_object('bank_name', r.bank_name,
    'account_holder', r.account_holder, 'clabe', r.clabe,
    'card_number', r.card_number, 'payment_link', r.payment_link,
    'instructions', r.instructions);
end;
$$;
revoke all on function public.save_payment_info(uuid, text, text, text, text, text, text) from public;
grant execute on function public.save_payment_info(uuid, text, text, text, text, text, text) to authenticated;

-- ===== 2. Catálogo público con datos de pago (recrea la de 0032) =====
create or replace function public.get_public_catalog(p_slug text)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare v_result jsonb;
begin
  perform public.release_expired_online_orders();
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
               'id', v.id, 'size', v.size, 'color', v.color, 'price', v.price,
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
      'delivery_zones', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', z.id, 'name', z.name, 'method', z.method,
          'fee', z.fee, 'sort_order', z.sort_order)
          order by z.sort_order, z.name)
        from public.delivery_zones z
        where z.business_id = (select id from biz) and z.is_active
      ), '[]'::jsonb),
      'payment_info', coalesce((
        select jsonb_strip_nulls(jsonb_build_object(
          'bank_name', nullif(trim(pi.bank_name), ''),
          'account_holder', nullif(trim(pi.account_holder), ''),
          'clabe', nullif(trim(pi.clabe), ''),
          'card_number', nullif(trim(pi.card_number), ''),
          'payment_link', nullif(trim(pi.payment_link), ''),
          'instructions', nullif(trim(pi.instructions), '')))
        from public.business_payment_info pi
        where pi.business_id = (select id from biz)
      ), '{}'::jsonb),
      'products', coalesce((
        select jsonb_agg(
          jsonb_build_object(
            'id', id, 'name', name, 'brand', brand, 'description', description,
            'compatible_models', compatible_models, 'category', category,
            'image_url', image_url, 'online_featured', online_featured,
            'price', price, 'variants', variants
          ) order by online_featured desc, name
        ) from prods
      ), '[]'::jsonb)
    )
  end into v_result;
  return v_result;
end;
$$;
revoke all on function public.get_public_catalog(text) from public;
grant execute on function public.get_public_catalog(text) to anon, authenticated;

-- ===== 3. Seguimiento público del pedido (folio + WhatsApp) =====
create or replace function public.get_order_status(p_folio text, p_phone text)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  v_folio text := upper(trim(coalesce(p_folio, '')));
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_result jsonb;
begin
  perform public.release_expired_online_orders();
  if length(v_phone) = 12 and v_phone like '52%' then
    v_phone := substr(v_phone, 3);
  end if;
  if v_folio = '' or v_phone !~ '^[0-9]{10}$' then
    return null;
  end if;
  select jsonb_build_object(
    'business_name', b.name,
    'business_slug', b.slug,
    'folio', o.folio,
    'status', o.status,
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_name', i.product_name, 'variant_label', i.variant_label,
        'qty', i.qty, 'unit_price', i.unit_price)
        order by i.product_name, i.variant_label)
      from (
        select product_name, variant_label, sum(qty) as qty, unit_price
        from public.online_order_items
        where order_id = o.id
        group by product_name, variant_label, unit_price
      ) i
    ), '[]'::jsonb),
    'subtotal', o.subtotal,
    'delivery_fee', o.delivery_fee,
    'total', o.total,
    'paid', coalesce(p.paid, 0),
    'balance', o.total - coalesce(p.paid, 0),
    'delivery_method', o.delivery_method,
    'delivery_zone_name', coalesce(z.name, ''),
    'carrier', o.carrier,
    'tracking_number', o.tracking_number,
    'expires_at', case when coalesce(p.paid, 0) > 0 then null else o.expires_at end,
    'created_at', o.created_at
  ) into v_result
  from public.online_orders o
  join public.businesses b on b.id = o.business_id
  left join public.delivery_zones z on z.id = o.delivery_zone_id
  left join (
    select order_id, sum(amount) as paid
    from public.online_order_payments
    group by order_id
  ) p on p.order_id = o.id
  where upper(o.folio) = v_folio and o.customer_phone = v_phone;
  return v_result;
end;
$$;
revoke all on function public.get_order_status(text, text) from public;
grant execute on function public.get_order_status(text, text) to anon, authenticated;

-- ===== Verificación (correr aparte, no forma parte de la migración) =====
-- select * from public.business_payment_info;
-- select public.get_public_catalog('modas-sophie') -> 'payment_info';
-- select public.get_order_status('MS-XXXXXX', '7710000000'); -- folio real + su WhatsApp
-- select public.get_order_status('MS-XXXXXX', '7711111111'); -- debe dar null
