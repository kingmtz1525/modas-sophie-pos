-- MODAS SOPHIE POS | Migración 0035: crecimiento (fase 5, 2026-12-18)
--
-- 1. Cupones de descuento por negocio (porcentaje o monto fijo, compra
--    mínima, usos máximos y vigencia opcionales). La tienda los valida con
--    validate_coupon sin consumirlos; al crear el pedido el servidor los
--    revalida con lock, calcula el descuento y consume un uso. Cancelar el
--    pedido (a mano o por vencimiento) devuelve el uso.
-- 2. Envío gratis a domicilio desde un monto (free_shipping_from en
--    business_payment_info, null = apagado): si productos menos descuento
--    alcanza el umbral y el método es domicilio, el costo queda en $0 en
--    el servidor. El catálogo público expone el umbral para anunciarlo.
-- 3. online_orders gana coupon_code y discount;
--    total = subtotal - discount + delivery_fee.
-- 4. list_online_customers: clientes en línea agrupados por teléfono para
--    reactivarlos por WhatsApp.
-- Las funciones recreadas salen de las vigentes (0030/0032/0034) con solo
-- los cambios de esta fase, para no reintroducir errores ya corregidos
-- (agregados anidados 0031, sales_check 0033).

-- ===== 1. Cupones =====
create table if not exists public.coupons (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete restrict,
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{2,23}$'),
  kind text not null check (kind in ('percent','fixed')),
  value numeric(12,2) not null check (value > 0),
  min_subtotal numeric(12,2) not null default 0 check (min_subtotal >= 0),
  max_uses integer check (max_uses is null or max_uses > 0),
  used_count integer not null default 0 check (used_count >= 0),
  expires_at timestamptz,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (kind <> 'percent' or value <= 100),
  unique (business_id, code)
);
create index if not exists coupons_business_idx
  on public.coupons (business_id, is_active, code);

alter table public.coupons enable row level security;
revoke all on public.coupons from anon, authenticated;
grant select on public.coupons to authenticated;
drop policy if exists coupons_select on public.coupons;
create policy coupons_select on public.coupons
  for select to authenticated
  using ((select private.has_business_access(business_id)));

-- ===== 2. Campos nuevos: cupón en el pedido y umbral de envío gratis =====
alter table public.online_orders
  add column if not exists coupon_code text not null default '',
  add column if not exists discount numeric(12,2) not null default 0;
do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'online_orders_discount_check'
                   and conrelid = 'public.online_orders'::regclass) then
    alter table public.online_orders
      add constraint online_orders_discount_check
      check (discount >= 0 and discount <= subtotal);
  end if;
end $$;
-- Un cupón del 100% con envío $0 deja total 0: se permite (antes total > 0).
alter table public.online_orders drop constraint if exists online_orders_total_check;
alter table public.online_orders
  add constraint online_orders_total_check check (total >= 0);

alter table public.business_payment_info
  add column if not exists free_shipping_from numeric(12,2)
    check (free_shipping_from is null or free_shipping_from > 0);

-- Descuento de un cupón sobre el subtotal de productos.
create or replace function private.coupon_discount(
  p_kind text, p_value numeric, p_subtotal numeric)
returns numeric
language sql immutable set search_path to ''
as $$
  select least(round(p_subtotal, 2),
    case when p_kind = 'percent' then round(p_subtotal * p_value / 100, 2)
         else round(p_value, 2) end)
$$;
revoke all on function private.coupon_discount(text, numeric, numeric) from public, anon, authenticated;

-- ===== 3. Cupones: CRUD solo dueño =====
create or replace function public.save_coupon(
  p_business uuid, p_id uuid, p_code text, p_kind text, p_value numeric,
  p_min_subtotal numeric default 0, p_max_uses integer default null,
  p_expires_at timestamptz default null, p_active boolean default true)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  v_code text := upper(trim(coalesce(p_code, '')));
  c public.coupons%rowtype;
begin
  if (select auth.uid()) is null or not private.is_owner()
     or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if v_code !~ '^[A-Z0-9][A-Z0-9_-]{2,23}$' then
    raise exception 'El código del cupón debe tener de 3 a 24 caracteres: letras, números, guion o guion bajo';
  end if;
  if p_kind not in ('percent','fixed') then
    raise exception 'Tipo de cupón no válido';
  end if;
  if p_value is null or p_value <= 0 then
    raise exception 'El descuento del cupón debe ser mayor a cero';
  end if;
  if p_kind = 'percent' and p_value > 100 then
    raise exception 'El porcentaje no puede pasar de 100';
  end if;
  if coalesce(p_min_subtotal, 0) < 0 then
    raise exception 'La compra mínima no es válida';
  end if;
  if p_max_uses is not null and p_max_uses <= 0 then
    raise exception 'Los usos máximos deben ser mayor a cero o quedar vacíos';
  end if;
  if p_id is null then
    insert into public.coupons
      (business_id, code, kind, value, min_subtotal, max_uses, expires_at, is_active)
    values (p_business, v_code, p_kind, round(p_value, 2),
            round(coalesce(p_min_subtotal, 0), 2), p_max_uses, p_expires_at,
            coalesce(p_active, true))
    returning * into c;
  else
    update public.coupons
      set code = v_code, kind = p_kind, value = round(p_value, 2),
          min_subtotal = round(coalesce(p_min_subtotal, 0), 2),
          max_uses = p_max_uses, expires_at = p_expires_at,
          is_active = coalesce(p_active, true)
      where id = p_id and business_id = p_business
      returning * into c;
    if not found then raise exception 'Ese cupón ya no existe'; end if;
  end if;
  perform private.audit('coupon_save', 'coupons', c.id, p_business, null,
    jsonb_build_object('code', c.code, 'kind', c.kind, 'value', c.value,
                       'is_active', c.is_active));
  return jsonb_build_object('id', c.id, 'code', c.code, 'kind', c.kind,
    'value', c.value, 'min_subtotal', c.min_subtotal, 'max_uses', c.max_uses,
    'used_count', c.used_count, 'expires_at', c.expires_at,
    'is_active', c.is_active);
exception when unique_violation then
  raise exception 'Ya hay un cupón con ese código en este negocio';
end;
$$;
revoke all on function public.save_coupon(uuid, uuid, text, text, numeric, numeric, integer, timestamptz, boolean) from public;
grant execute on function public.save_coupon(uuid, uuid, text, text, numeric, numeric, integer, timestamptz, boolean) to authenticated;

-- Borrar: si ya se usó se desactiva (el historial de pedidos lo nombra).
create or replace function public.delete_coupon(p_business uuid, p_id uuid)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare c public.coupons%rowtype; v_used boolean;
begin
  if (select auth.uid()) is null or not private.is_owner()
     or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  select * into c from public.coupons
    where id = p_id and business_id = p_business for update;
  if not found then raise exception 'Ese cupón ya no existe'; end if;
  v_used := c.used_count > 0 or exists (
    select 1 from public.online_orders
    where business_id = p_business and coupon_code = c.code);
  if v_used then
    update public.coupons set is_active = false where id = c.id;
    return jsonb_build_object('deleted', false, 'deactivated', true);
  end if;
  delete from public.coupons where id = c.id;
  return jsonb_build_object('deleted', true, 'deactivated', false);
end;
$$;
revoke all on function public.delete_coupon(uuid, uuid) from public;
grant execute on function public.delete_coupon(uuid, uuid) to authenticated;

-- ===== 4. Validar cupón desde la tienda (anon, no consume) =====
create or replace function public.validate_coupon(
  p_slug text, p_code text, p_subtotal numeric)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  v_code text := upper(trim(coalesce(p_code, '')));
  v_subtotal numeric := round(coalesce(p_subtotal, 0), 2);
  c public.coupons%rowtype;
  v_biz uuid;
begin
  select id into v_biz from public.businesses
    where slug = lower(trim(coalesce(p_slug, ''))) and is_active;
  if v_biz is null or v_code = '' then
    return jsonb_build_object('valid', false, 'code', v_code, 'discount', 0,
      'message', 'Ese cupón no existe. Revisa el código.');
  end if;
  select * into c from public.coupons
    where business_id = v_biz and code = v_code;
  if not found or not c.is_active then
    return jsonb_build_object('valid', false, 'code', v_code, 'discount', 0,
      'message', 'Ese cupón no existe o ya no está activo.');
  end if;
  if c.expires_at is not null and c.expires_at < now() then
    return jsonb_build_object('valid', false, 'code', v_code, 'discount', 0,
      'message', 'Ese cupón ya venció.');
  end if;
  if c.max_uses is not null and c.used_count >= c.max_uses then
    return jsonb_build_object('valid', false, 'code', v_code, 'discount', 0,
      'message', 'Ese cupón ya se agotó.');
  end if;
  if v_subtotal < c.min_subtotal then
    return jsonb_build_object('valid', false, 'code', v_code, 'discount', 0,
      'message', 'Ese cupón aplica en compras desde $' ||
        trim(to_char(c.min_subtotal, 'FM999999990.00')) || ' de productos.');
  end if;
  return jsonb_build_object('valid', true, 'code', c.code, 'kind', c.kind,
    'value', c.value,
    'discount', private.coupon_discount(c.kind, c.value, v_subtotal),
    'message', 'Cupón ' || c.code || ' aplicado.');
end;
$$;
revoke all on function public.validate_coupon(text, text, numeric) from public;
grant execute on function public.validate_coupon(text, text, numeric) to anon, authenticated;

-- ===== 5. Datos de pago y envío: umbral de envío gratis =====
-- La firma vieja se retira; la nueva trae el umbral con default, así una
-- app en caché sigue guardando (el umbral le llega null y queda apagado
-- hasta que se capture con la versión nueva).
drop function if exists public.save_payment_info(uuid, text, text, text, text, text, text);
create or replace function public.save_payment_info(
  p_business uuid, p_bank_name text default '', p_account_holder text default '',
  p_clabe text default '', p_card_number text default '',
  p_payment_link text default '', p_instructions text default '',
  p_free_shipping_from numeric default null)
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
  if p_free_shipping_from is not null and p_free_shipping_from <= 0 then
    raise exception 'El monto de envío gratis debe ser mayor a cero o quedar vacío';
  end if;
  if v_link <> '' and (v_link !~ '^https://[^[:space:]]+$' or length(v_link) > 500) then
    raise exception 'El link de pago debe empezar con https://';
  end if;
  insert into public.business_payment_info
    (business_id, bank_name, account_holder, clabe, card_number,
     payment_link, instructions, free_shipping_from, updated_at)
  values (p_business, left(trim(coalesce(p_bank_name, '')), 80),
          left(trim(coalesce(p_account_holder, '')), 120), v_clabe, v_card,
          v_link, left(trim(coalesce(p_instructions, '')), 500),
          case when p_free_shipping_from is null then null
               else round(p_free_shipping_from, 2) end, now())
  on conflict (business_id) do update
    set bank_name = excluded.bank_name,
        account_holder = excluded.account_holder,
        clabe = excluded.clabe,
        card_number = excluded.card_number,
        payment_link = excluded.payment_link,
        instructions = excluded.instructions,
        free_shipping_from = excluded.free_shipping_from,
        updated_at = now()
  returning * into r;
  -- La auditoría no guarda CLABE ni tarjeta completas, solo qué campos hay.
  perform private.audit('payment_info_save', 'business_payment_info', r.business_id,
    p_business, null,
    jsonb_build_object('bank_name', r.bank_name,
      'has_clabe', r.clabe <> '', 'has_card', r.card_number <> '',
      'has_link', r.payment_link <> '',
      'free_shipping_from', r.free_shipping_from));
  return jsonb_build_object('bank_name', r.bank_name,
    'account_holder', r.account_holder, 'clabe', r.clabe,
    'card_number', r.card_number, 'payment_link', r.payment_link,
    'instructions', r.instructions, 'free_shipping_from', r.free_shipping_from);
end;
$$;
revoke all on function public.save_payment_info(uuid, text, text, text, text, text, text, numeric) from public;
grant execute on function public.save_payment_info(uuid, text, text, text, text, text, text, numeric) to authenticated;


-- ===== 6. Catálogo público con umbral de envío gratis =====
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
      'free_shipping_from', (
        select pi.free_shipping_from from public.business_payment_info pi
        where pi.business_id = (select id from biz)
      ),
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


-- ===== 7. Apartado vencido devuelve el uso del cupón =====
create or replace function public.release_expired_online_orders()
returns integer
language plpgsql security definer set search_path to ''
as $$
declare o record; it record; v_count integer := 0;
begin
  for o in
    select oo.* from public.online_orders oo
    where oo.status in ('nuevo','apartado')
      and oo.expires_at is not null and oo.expires_at < now()
      and not exists (select 1 from public.online_order_payments p where p.order_id = oo.id)
    for update skip locked
  loop
    for it in select * from public.online_order_items where order_id = o.id loop
      perform private.online_stock_move(it.branch_id, it.variant_id, it.qty,
        'online_release_in', 'Apartado vencido ' || o.folio);
    end loop;
    if o.coupon_code <> '' then
      update public.coupons set used_count = greatest(used_count - 1, 0)
        where business_id = o.business_id and code = o.coupon_code;
    end if;
    update public.online_orders
      set status = 'cancelado', expires_at = null, updated_at = now(),
          notes = left(trim(notes || ' Cancelado solo: venció sin anticipo.'), 300)
      where id = o.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.release_expired_online_orders() from public;
grant execute on function public.release_expired_online_orders() to anon, authenticated;


-- ===== 8. Crear pedido con cupón y envío gratis (recrea la de 0032) =====
-- El cupón viaja en p_delivery.coupon_code: la firma no cambia y una
-- tienda vieja en caché sigue pudiendo pedir sin cupón.
create or replace function public.create_online_order(
  p_slug text, p_name text, p_phone text, p_items jsonb,
  p_delivery jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  -- Configuración por defecto de la fase 2.
  c_hold_hours constant integer := 24;
  c_max_lines constant integer := 20;
  c_max_qty_line constant integer := 10;
  c_max_open_new constant integer := 3;
  v_biz public.businesses%rowtype;
  v_name text := trim(coalesce(p_name, ''));
  v_phone text := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');
  v_item jsonb; v_variant uuid; v_qty integer;
  v_price numeric; v_pname text; v_label text;
  v_total numeric := 0; v_subtotal numeric := 0; v_order uuid;
  v_method text := coalesce(nullif(trim(p_delivery->>'method'), ''), 'punto');
  v_zone public.delivery_zones%rowtype; v_fee numeric := 0;
  v_address text := left(trim(coalesce(p_delivery->>'address', '')), 300);
  v_reference text := left(trim(coalesce(p_delivery->>'reference', '')), 200); v_folio text; v_prefix text;
  v_stock integer; v_left integer; alloc record; v_try integer;
  v_coupon_code text := upper(trim(coalesce(p_delivery->>'coupon_code', '')));
  v_coupon public.coupons%rowtype; v_discount numeric := 0;
  v_free_from numeric;
  v_lines jsonb := '[]'::jsonb;
begin
  perform public.release_expired_online_orders();
  select * into v_biz from public.businesses
    where slug = lower(trim(coalesce(p_slug, ''))) and is_active;
  if not found then raise exception 'Esta tienda no está disponible'; end if;
  if length(v_name) < 2 or length(v_name) > 80 then
    raise exception 'Escribe tu nombre para hacer el pedido';
  end if;
  if length(v_phone) = 12 and left(v_phone, 2) = '52' then v_phone := right(v_phone, 10); end if;
  if length(v_phone) <> 10 then
    raise exception 'Escribe tu WhatsApp a 10 dígitos';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
     or jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > c_max_lines then
    raise exception 'Tu pedido no es válido, revisa los productos';
  end if;

  -- Un solo pedido a la vez por teléfono+negocio: el límite anti-abuso y el
  -- descuento de stock quedan serializados.
  -- Entrega: el costo sale de la zona en el servidor, nunca del cliente.
  -- Sin p_delivery (tienda vieja en caché) queda punto acordado sin costo.
  if v_method not in ('punto','domicilio','paqueteria') then
    raise exception 'Elige cómo quieres recibir tu pedido';
  end if;
  if nullif(trim(coalesce(p_delivery->>'zone_id', '')), '') is not null then
    begin
      select * into v_zone from public.delivery_zones
        where id = (p_delivery->>'zone_id')::uuid
          and business_id = v_biz.id and is_active;
    exception when others then
      raise exception 'Elige cómo quieres recibir tu pedido';
    end;
    if not found or v_zone.method <> v_method then
      raise exception 'Elige cómo quieres recibir tu pedido';
    end if;
    v_fee := v_zone.fee;
  elsif v_method <> 'punto' then
    raise exception 'Elige cómo quieres recibir tu pedido';
  end if;
  if v_method in ('domicilio','paqueteria') and length(v_address) < 10 then
    raise exception 'Escribe tu dirección completa (calle, número y colonia) para la entrega';
  end if;
  if v_method = 'punto' then v_address := ''; v_reference := ''; end if;

  perform pg_advisory_xact_lock(hashtextextended(v_biz.id::text || v_phone, 0));
  if (select count(*) from public.online_orders
      where business_id = v_biz.id and customer_phone = v_phone and status = 'nuevo')
     >= c_max_open_new then
    raise exception 'Ya tienes % pedidos en espera de anticipo. Confirma uno por WhatsApp antes de hacer otro.', c_max_open_new;
  end if;

  -- Valida líneas y junta el detalle con precio del servidor.
  for v_item in select * from jsonb_array_elements(p_items) loop
    begin
      v_variant := (v_item->>'variant_id')::uuid;
      v_qty := (v_item->>'qty')::integer;
    exception when others then
      raise exception 'Tu pedido no es válido, revisa los productos';
    end;
    if v_qty is null or v_qty < 1 or v_qty > c_max_qty_line then
      raise exception 'Cantidad no válida en tu pedido';
    end if;
    if exists (select 1 from jsonb_array_elements(v_lines) l
               where (l->>'variant_id')::uuid = v_variant) then
      raise exception 'Tu pedido trae un producto repetido, revisa las cantidades';
    end if;
    select coalesce(p.online_price, v.sale_price), p.name,
           trim(both ' ·' from concat_ws(' · ', nullif(v.size, ''), nullif(v.color, '')))
      into v_price, v_pname, v_label
      from public.product_variants v
      join public.products p on p.id = v.product_id
      where v.id = v_variant and v.business_id = v_biz.id
        and v.is_active and p.is_active and p.online_published;
    if not found then
      raise exception 'Un producto de tu pedido ya no está disponible en línea';
    end if;
    v_subtotal := v_subtotal + round(v_price * v_qty, 2);
    v_lines := v_lines || jsonb_build_object(
      'variant_id', v_variant, 'qty', v_qty, 'unit_price', v_price,
      'product_name', v_pname, 'variant_label', v_label);
  end loop;
  if v_subtotal <= 0 then raise exception 'Tu pedido no es válido, revisa los productos'; end if;

  -- Cupón: se revalida en el servidor con lock y consume un uso aquí
  -- mismo; si el pedido se cancela o vence, el uso se devuelve.
  if v_coupon_code <> '' then
    select * into v_coupon from public.coupons
      where business_id = v_biz.id and code = v_coupon_code for update;
    if not found or not v_coupon.is_active then
      raise exception 'Ese cupón no existe o ya no está activo. Quítalo e inténtalo otra vez.';
    end if;
    if v_coupon.expires_at is not null and v_coupon.expires_at < now() then
      raise exception 'Ese cupón ya venció. Quítalo e inténtalo otra vez.';
    end if;
    if v_coupon.max_uses is not null and v_coupon.used_count >= v_coupon.max_uses then
      raise exception 'Ese cupón ya se agotó. Quítalo e inténtalo otra vez.';
    end if;
    if v_subtotal < v_coupon.min_subtotal then
      raise exception 'Ese cupón aplica en compras desde $% de productos.',
        trim(to_char(v_coupon.min_subtotal, 'FM999999990.00'));
    end if;
    v_discount := private.coupon_discount(v_coupon.kind, v_coupon.value, v_subtotal);
    update public.coupons set used_count = used_count + 1 where id = v_coupon.id;
  end if;

  -- Envío gratis a domicilio desde el umbral que fijó el dueño
  -- (productos menos descuento). Paquetería y punto no cambian.
  select free_shipping_from into v_free_from
    from public.business_payment_info where business_id = v_biz.id;
  if v_method = 'domicilio' and v_free_from is not null
     and v_subtotal - v_discount >= v_free_from then
    v_fee := 0;
  end if;
  v_total := v_subtotal - v_discount + v_fee;

  -- Folio único por negocio, sin caracteres que se confundan al dictarlo.
  v_prefix := case v_biz.slug when 'modas-sophie' then 'MS'
                              when 'sophie-phone' then 'SP' else 'PD' end;
  for v_try in 1..20 loop
    v_folio := v_prefix || '-' || (
      select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
        1 + floor(random() * 32)::integer, 1), '')
      from generate_series(1, 6));
    exit when not exists (select 1 from public.online_orders
                          where business_id = v_biz.id and folio = v_folio);
  end loop;

  insert into public.online_orders
    (business_id, folio, customer_name, customer_phone, status, subtotal,
     delivery_method, delivery_zone_id, delivery_fee, delivery_address,
     delivery_reference, coupon_code, discount, total, expires_at)
  values (v_biz.id, v_folio, v_name, v_phone, 'nuevo', v_subtotal,
          v_method, v_zone.id, v_fee, v_address, v_reference,
          v_coupon_code, v_discount, v_total,
          now() + make_interval(hours => c_hold_hours))
  returning id into v_order;

  -- Reserva: bloquea las filas de stock y descuenta, Principal primero y
  -- luego la sucursal con más existencia.
  for v_item in select * from jsonb_array_elements(v_lines) loop
    v_variant := (v_item->>'variant_id')::uuid;
    v_left := (v_item->>'qty')::integer;
    perform 1 from public.stock_levels
      where variant_id = v_variant and business_id = v_biz.id
      order by branch_id for update;
    select coalesce(sum(quantity), 0) into v_stock from public.stock_levels
      where variant_id = v_variant and business_id = v_biz.id;
    if v_stock < v_left then
      raise exception 'Ya no hay existencias suficientes de %. Actualiza el catálogo e inténtalo otra vez.',
        v_item->>'product_name';
    end if;
    for alloc in
      select s.branch_id, s.quantity
      from public.stock_levels s
      join public.branches b on b.id = s.branch_id and b.is_active
      where s.variant_id = v_variant and s.business_id = v_biz.id and s.quantity > 0
      order by (b.name = 'Principal') desc, s.quantity desc
    loop
      exit when v_left <= 0;
      v_qty := least(v_left, alloc.quantity);
      perform private.online_stock_move(alloc.branch_id, v_variant, -v_qty,
        'online_reserve_out', 'Pedido en línea ' || v_folio);
      insert into public.online_order_items
        (order_id, business_id, branch_id, variant_id, product_name, variant_label, qty, unit_price)
      values (v_order, v_biz.id, alloc.branch_id, v_variant,
              v_item->>'product_name', v_item->>'variant_label', v_qty,
              (v_item->>'unit_price')::numeric);
      v_left := v_left - v_qty;
    end loop;
    if v_left > 0 then
      raise exception 'Ya no hay existencias suficientes de %. Actualiza el catálogo e inténtalo otra vez.',
        v_item->>'product_name';
    end if;
  end loop;

  return jsonb_build_object(
    'id', v_order, 'folio', v_folio, 'subtotal', v_subtotal,
    'delivery_fee', v_fee, 'coupon_code', v_coupon_code,
    'discount', v_discount, 'total', v_total,
    'expires_at', now() + make_interval(hours => c_hold_hours));
end;
$$;
revoke all on function public.create_online_order(text, text, text, jsonb, jsonb) from public;
grant execute on function public.create_online_order(text, text, text, jsonb, jsonb) to anon, authenticated;


-- ===== 9. Lista de pedidos con cupón (recrea la de 0032) =====
create or replace function public.list_online_orders(p_business uuid)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  perform public.release_expired_online_orders();
  select coalesce(jsonb_agg(row_data order by created_at desc), '[]'::jsonb)
    into v_result
  from (
    select o.created_at, jsonb_build_object(
      'id', o.id, 'folio', o.folio, 'customer_name', o.customer_name,
      'customer_phone', o.customer_phone, 'status', o.status,
      'subtotal', o.subtotal, 'coupon_code', o.coupon_code,
      'discount', o.discount,
      'delivery_method', o.delivery_method,
      'delivery_zone_id', o.delivery_zone_id,
      'delivery_zone_name', coalesce(z.name, ''),
      'delivery_fee', o.delivery_fee,
      'delivery_address', o.delivery_address,
      'delivery_reference', o.delivery_reference,
      'carrier', o.carrier, 'tracking_number', o.tracking_number,
      'customer_orders_count', coalesce(hist.cnt, 0),
      'customer_total_spent', coalesce(hist.spent, 0),
      'total', o.total, 'paid', coalesce(pay.paid, 0),
      'balance', o.total - coalesce(pay.paid, 0),
      'expires_at', o.expires_at, 'sale_id', o.sale_id, 'notes', o.notes,
      'created_at', o.created_at,
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_name', g.product_name, 'variant_label', g.variant_label,
          'qty', g.qty, 'unit_price', g.unit_price)
          order by g.product_name, g.variant_label)
        from (
          select i.product_name, i.variant_label, sum(i.qty) as qty, i.unit_price
          from public.online_order_items i where i.order_id = o.id
          group by i.product_name, i.variant_label, i.unit_price
        ) g
      ), '[]'::jsonb),
      'payments', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', p.id, 'amount', p.amount, 'method', p.method,
          'note', p.note, 'created_at', p.created_at) order by p.created_at)
        from public.online_order_payments p where p.order_id = o.id
      ), '[]'::jsonb)
    ) as row_data
    from public.online_orders o
    left join public.delivery_zones z on z.id = o.delivery_zone_id
    left join lateral (
      select count(*) filter (where h.status <> 'cancelado') as cnt,
             coalesce(sum(h.total) filter (where h.status = 'entregado'), 0) as spent
      from public.online_orders h
      where h.business_id = o.business_id and h.customer_phone = o.customer_phone
    ) hist on true
    left join lateral (
      select sum(amount) as paid from public.online_order_payments
      where order_id = o.id
    ) pay on true
    where o.business_id = p_business
  ) x;
  return v_result;
end;
$$;
revoke all on function public.list_online_orders(uuid) from public;
grant execute on function public.list_online_orders(uuid) to authenticated;


-- ===== 10. Ajustar entrega respeta el descuento =====
create or replace function public.update_online_order_delivery(
  p_order uuid, p_fee numeric, p_carrier text default '',
  p_tracking text default '', p_address text default null)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare o public.online_orders%rowtype; v_paid numeric; v_total numeric; v_status text;
begin
  select * into o from public.online_orders where id = p_order for update;
  if not found or (select auth.uid()) is null
     or not private.has_business_access(o.business_id) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if o.status in ('entregado','cancelado') then
    raise exception 'Este pedido ya está % y su entrega no se puede cambiar', o.status;
  end if;
  if p_fee is null or p_fee < 0 then
    raise exception 'El costo de envío no es válido';
  end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.online_order_payments where order_id = o.id;
  v_total := o.subtotal - o.discount + round(p_fee, 2);
  if v_total < v_paid then
    raise exception 'El total con ese envío quedaría abajo de lo ya abonado (%)', v_paid;
  end if;
  -- Enviado conserva su estado; los demás se recalculan según lo pagado.
  v_status := case
    when o.status = 'enviado' then 'enviado'
    when v_paid >= v_total and v_paid > 0 then 'pagado'
    when v_paid > 0 then 'apartado'
    else 'nuevo' end;
  update public.online_orders
    set delivery_fee = round(p_fee, 2), total = v_total, status = v_status,
        carrier = left(trim(coalesce(p_carrier, '')), 80),
        tracking_number = left(trim(coalesce(p_tracking, '')), 80),
        delivery_address = case when p_address is null then delivery_address
                                else left(trim(p_address), 300) end,
        updated_at = now()
    where id = o.id;
  perform private.audit('online_delivery', 'online_orders', o.id, o.business_id, null,
    jsonb_build_object('folio', o.folio, 'delivery_fee', round(p_fee, 2),
                       'total', v_total, 'carrier', left(trim(coalesce(p_carrier, '')), 80),
                       'tracking_number', left(trim(coalesce(p_tracking, '')), 80)));
  return jsonb_build_object('status', v_status, 'delivery_fee', round(p_fee, 2),
                            'total', v_total, 'paid', v_paid,
                            'balance', v_total - v_paid);
end;
$$;
revoke all on function public.update_online_order_delivery(uuid, numeric, text, text, text) from public;
grant execute on function public.update_online_order_delivery(uuid, numeric, text, text, text) to authenticated;


-- ===== 11. Cancelar devuelve el cupón; la venta lo anota =====
create or replace function public.set_online_order_status(p_order uuid, p_status text)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  o public.online_orders%rowtype; it record; pay record;
  v_paid numeric; v_balance numeric; v_branch uuid; v_customer uuid;
  v_sale uuid; v_ticket integer; v_item_id uuid; v_cost numeric; v_known boolean;
  v_method uuid; v_kind text;
begin
  select * into o from public.online_orders where id = p_order for update;
  if not found or (select auth.uid()) is null
     or not private.has_business_access(o.business_id) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if p_status not in ('enviado','entregado','cancelado') then
    raise exception 'Estado no válido';
  end if;
  if o.status in ('entregado','cancelado') then
    raise exception 'Este pedido ya está % y no se puede cambiar', o.status;
  end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.online_order_payments where order_id = o.id;
  v_balance := o.total - v_paid;

  if p_status = 'cancelado' then
    for it in select * from public.online_order_items where order_id = o.id loop
      perform private.online_stock_move(it.branch_id, it.variant_id, it.qty,
        'online_release_in', 'Pedido cancelado ' || o.folio);
    end loop;
    if o.coupon_code <> '' then
      update public.coupons set used_count = greatest(used_count - 1, 0)
        where business_id = o.business_id and code = o.coupon_code;
    end if;
    update public.online_orders
      set status = 'cancelado', expires_at = null, updated_at = now() where id = o.id;
    perform private.audit('online_cancel', 'online_orders', o.id, o.business_id, null,
      jsonb_build_object('folio', o.folio, 'paid', v_paid));
    return jsonb_build_object('status', 'cancelado', 'paid', v_paid, 'balance', v_balance);
  end if;

  if p_status = 'enviado' then
    update public.online_orders
      set status = 'enviado', updated_at = now() where id = o.id;
    perform private.audit('online_shipped', 'online_orders', o.id, o.business_id, null,
      jsonb_build_object('folio', o.folio));
    return jsonb_build_object('status', 'enviado', 'paid', v_paid, 'balance', v_balance);
  end if;

  -- Entregado: venta real sin caja en Principal, sin volver a descontar
  -- stock (ya se descontó al reservar). Los abonos son los pagos de la
  -- venta; el saldo queda a crédito del cliente.
  select id into v_branch from public.branches
    where business_id = o.business_id and is_active
    order by (name = 'Principal') desc, created_at limit 1;
  if v_branch is null then raise exception 'No hay sucursal activa para registrar la venta'; end if;

  select id into v_customer from public.customers
    where business_id = o.business_id and branch_id = v_branch
      and regexp_replace(phone, '[^0-9]', '', 'g') = o.customer_phone and is_active
    order by created_at limit 1;
  if v_customer is null then
    insert into public.customers (business_id, branch_id, name, phone, notes)
    values (o.business_id, v_branch, o.customer_name, o.customer_phone,
            left('Cliente de pedido en línea ' || o.folio ||
              case when o.delivery_address <> ''
                   then '. Dirección: ' || o.delivery_address ||
                        case when o.delivery_reference <> ''
                             then ' (' || o.delivery_reference || ')' else '' end
                   else '' end, 300))
    returning id into v_customer;
  elsif o.delivery_address <> '' then
    -- Guarda la dirección en la ficha si aún no la tenía anotada.
    update public.customers
      set notes = left(trim(notes || ' Dirección: ' || o.delivery_address ||
            case when o.delivery_reference <> ''
                 then ' (' || o.delivery_reference || ')' else '' end), 300)
      where id = v_customer
        and position(o.delivery_address in coalesce(notes, '')) = 0;
  end if;

  insert into public.branch_counters (branch_id, last_ticket) values (v_branch, 1)
    on conflict (branch_id) do update
      set last_ticket = public.branch_counters.last_ticket + 1
    returning last_ticket into v_ticket;

  insert into public.sales
    (business_id, branch_id, session_id, cashier_id, customer_id, ticket_no,
     kind, subtotal, discount, total, paid_amount, credit_amount, note)
  values (o.business_id, v_branch, null, (select auth.uid()), v_customer, v_ticket,
          'normal', o.total, 0, o.total, v_paid, v_balance,
          left('Pedido en línea ' || o.folio ||
            case when o.delivery_fee > 0
                 then ' · Envío $' || trim(to_char(o.delivery_fee, 'FM999999990.00'))
                 else '' end ||
            case when o.discount > 0
                 then ' · Cupón ' || o.coupon_code || ' -$' ||
                      trim(to_char(o.discount, 'FM999999990.00'))
                 else '' end, 300))
  returning id into v_sale;

  for it in select * from public.online_order_items where order_id = o.id loop
    insert into public.sale_items
      (sale_id, business_id, branch_id, variant_id, description, quantity,
       unit_price, discount, line_total)
    values (v_sale, o.business_id, v_branch, it.variant_id,
            left(it.product_name ||
              case when it.variant_label <> '' then ' ' || replace(it.variant_label, ' · ', ' ') else '' end, 200),
            it.qty, it.unit_price, 0, round(it.qty * it.unit_price, 2))
    returning id into v_item_id;
    select c.cost_price, true into v_cost, v_known from public.variant_costs c
      where c.variant_id = it.variant_id and c.business_id = o.business_id;
    if not found then v_cost := 0; v_known := false; end if;
    insert into public.sale_item_costs (sale_item_id, business_id, unit_cost, cost_known)
    values (v_item_id, o.business_id, v_cost, v_known);
  end loop;

  for pay in select * from public.online_order_payments where order_id = o.id loop
    v_kind := case pay.method when 'efectivo' then 'cash'
                              when 'tarjeta' then 'card' else 'transfer' end;
    select id into v_method from public.payment_methods
      where business_id = o.business_id and kind = v_kind and is_active
      order by created_at limit 1;
    if v_method is null then
      raise exception 'No hay método de pago activo para registrar el abono de %', pay.method;
    end if;
    insert into public.sale_payments
      (sale_id, business_id, branch_id, payment_method_id, amount)
    values (v_sale, o.business_id, v_branch, v_method, pay.amount);
  end loop;

  if v_balance > 0 then
    insert into public.credits
      (sale_id, business_id, branch_id, customer_id, original_amount, balance)
    values (v_sale, o.business_id, v_branch, v_customer, v_balance, v_balance);
  end if;

  update public.online_orders
    set status = 'entregado', sale_id = v_sale, expires_at = null, updated_at = now()
    where id = o.id;
  perform private.audit('online_delivered', 'online_orders', o.id, o.business_id, v_branch,
    jsonb_build_object('folio', o.folio, 'sale_id', v_sale, 'ticket', v_ticket,
                       'total', o.total, 'paid', v_paid, 'credit', v_balance));
  return jsonb_build_object('status', 'entregado', 'sale_id', v_sale,
                            'ticket_no', v_ticket, 'paid', v_paid, 'balance', v_balance);
end;
$$;
revoke all on function public.set_online_order_status(uuid, text) from public;
grant execute on function public.set_online_order_status(uuid, text) to authenticated;


-- ===== 12. Seguimiento con cupón (recrea la de 0034) =====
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
    'coupon_code', o.coupon_code,
    'discount', o.discount,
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


-- ===== 13. Clientes en línea por teléfono (para reactivar) =====
create or replace function public.list_online_customers(p_business uuid)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  perform public.release_expired_online_orders();
  select coalesce(jsonb_agg(row_data order by last_order_at desc), '[]'::jsonb)
    into v_result
  from (
    select max(o.created_at) as last_order_at, jsonb_build_object(
      'customer_name', (array_agg(o.customer_name order by o.created_at desc))[1],
      'customer_phone', o.customer_phone,
      'orders_count', count(*) filter (where o.status <> 'cancelado'),
      'delivered_count', count(*) filter (where o.status = 'entregado'),
      'total_spent', coalesce(sum(o.total) filter (where o.status = 'entregado'), 0),
      'pending_balance', coalesce(sum(greatest(o.total - coalesce(pay.paid, 0), 0))
        filter (where o.status not in ('cancelado')), 0),
      'last_order_at', max(o.created_at),
      'last_folio', (array_agg(o.folio order by o.created_at desc))[1]
    ) as row_data
    from public.online_orders o
    left join lateral (
      select sum(amount) as paid from public.online_order_payments
      where order_id = o.id
    ) pay on true
    where o.business_id = p_business
    group by o.customer_phone
  ) x;
  return v_result;
end;
$$;
revoke all on function public.list_online_customers(uuid) from public;
grant execute on function public.list_online_customers(uuid) to authenticated;

-- ===== Verificación (correr aparte, no forma parte de la migración) =====
-- select code, kind, value, used_count, is_active from public.coupons;
--   Esperado: sin filas (los cupones los crea César).
-- select business_id, free_shipping_from from public.business_payment_info;
--   Esperado: una fila por negocio, umbral null hasta que César lo fije.
-- select public.validate_coupon('modas-sophie', 'NOEXISTE', 500);
--   Esperado: {"valid": false, ...} sin consumir nada.
-- select public.get_public_catalog('modas-sophie') -> 'free_shipping_from';
--   Esperado: null mientras no se capture umbral.
-- select public.list_online_customers(id) from public.businesses
--   where slug = 'modas-sophie';
--   Esperado: clientes agrupados por teléfono (con sesión del dueño).
