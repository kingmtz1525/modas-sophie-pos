-- MODAS SOPHIE POS | Migración 0036: preventa por pedido con meta (2026-12-18)
-- Modelo de César: sube productos en preventa con meta de piezas y fecha
-- de cierre; los apartados cuentan para la meta y al alcanzarla compra el
-- lote y entrega al llegar. Si cierra sin meta, devuelve anticipos.
-- Preventa no exige ni descuenta stock; carrito mixto permitido.
-- Funciones recreadas transformando las vigentes de 0035 (cupones, envío
-- gratis, sales_check y agregados sin anidar quedan intactos).

-- ===== 1. Campos de preventa =====
alter table public.products
  add column if not exists sale_mode text not null default 'normal'
    check (sale_mode in ('normal','preventa')),
  add column if not exists preorder_goal integer
    check (preorder_goal is null or preorder_goal > 0),
  add column if not exists preorder_closes_at timestamptz;
do $$
begin
  if not exists (select 1 from pg_constraint
                 where conname = 'products_preventa_completa_check'
                   and conrelid = 'public.products'::regclass) then
    alter table public.products
      add constraint products_preventa_completa_check
      check (sale_mode = 'normal'
             or (preorder_goal is not null and preorder_closes_at is not null));
  end if;
end $$;
alter table public.online_order_items
  add column if not exists is_preorder boolean not null default false;

-- ===== 2. Catálogo público con preventa (recrea la de 0035) =====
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
    select v.id, v.product_id, v.size, v.color, p.sale_mode,
           coalesce(p.online_price, v.sale_price) as price,
           coalesce(sum(s.quantity), 0)::integer as stock
    from biz b
    join public.products p
      on p.business_id = b.id and p.online_published and p.is_active
    join public.product_variants v
      on v.product_id = p.id and v.business_id = b.id and v.is_active
    left join public.stock_levels s on s.variant_id = v.id
    group by v.id, v.product_id, v.size, v.color, p.sale_mode, p.online_price, v.sale_price
    -- Preventa se muestra aunque no haya existencia; normal exige stock.
    having p.sale_mode = 'preventa' or coalesce(sum(s.quantity), 0) > 0
  ),
  prods as (
    select p.id, p.name, p.brand, p.description, p.compatible_models,
           p.image_url, p.online_featured, c.name as category,
           p.sale_mode, p.preorder_goal, p.preorder_closes_at,
           coalesce(res.reserved, 0) as preorder_reserved,
           (p.preorder_goal is not null
             and coalesce(res.reserved, 0) >= p.preorder_goal) as preorder_goal_reached,
           (p.preorder_closes_at is not null
             and p.preorder_closes_at <= now()) as preorder_closed,
           min(v.price) as price,
           jsonb_agg(
             jsonb_build_object(
               'id', v.id, 'size', v.size, 'color', v.color, 'price', v.price,
               'availability', case when v.sale_mode = 'preventa' then 'preventa'
                                    when v.stock <= 3 then 'low' else 'ok' end,
               'max_qty', case when v.sale_mode = 'preventa' then 99 else v.stock end
             ) order by v.size, v.color
           ) as variants
    from biz b
    join public.products p
      on p.business_id = b.id and p.online_published and p.is_active
    join vars v on v.product_id = p.id
    left join public.categories c on c.id = p.category_id and c.is_active
    -- Apartados que cuentan para la meta: pedidos no cancelados (los
    -- vencidos sin anticipo ya se cancelaron arriba al liberar).
    left join lateral (
      select sum(i.qty)::integer as reserved
      from public.online_order_items i
      join public.online_orders o on o.id = i.order_id and o.status <> 'cancelado'
      join public.product_variants pv on pv.id = i.variant_id
      where pv.product_id = p.id and i.is_preorder
    ) res on true
    group by p.id, c.name, res.reserved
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
            'sale_mode', sale_mode, 'preorder_goal', preorder_goal,
            'preorder_reserved', preorder_reserved,
            'preorder_closes_at', preorder_closes_at,
            'preorder_goal_reached', preorder_goal_reached,
            'preorder_closed', preorder_closed,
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

-- ===== 3. Apartado vencido: preventa no devuelve stock =====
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
    for it in select * from public.online_order_items
              where order_id = o.id and not is_preorder loop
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

-- ===== 4. Crear pedido con preventa (recrea la de 0035, misma firma) =====
-- Ítems de preventa no exigen ni descuentan stock; los normales como hoy.
-- Carrito mixto permitido. Preventa cerrada por fecha se rechaza.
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
  v_mode text; v_closes timestamptz; v_branch uuid;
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
           trim(both ' ·' from concat_ws(' · ', nullif(v.size, ''), nullif(v.color, ''))),
           p.sale_mode, p.preorder_closes_at
      into v_price, v_pname, v_label, v_mode, v_closes
      from public.product_variants v
      join public.products p on p.id = v.product_id
      where v.id = v_variant and v.business_id = v_biz.id
        and v.is_active and p.is_active and p.online_published;
    if not found then
      raise exception 'Un producto de tu pedido ya no está disponible en línea';
    end if;
    if v_mode = 'preventa' and v_closes is not null and v_closes <= now() then
      raise exception 'La preventa de % ya cerró. Quítalo de tu pedido e inténtalo otra vez.',
        v_pname;
    end if;
    v_subtotal := v_subtotal + round(v_price * v_qty, 2);
    v_lines := v_lines || jsonb_build_object(
      'variant_id', v_variant, 'qty', v_qty, 'unit_price', v_price,
      'product_name', v_pname, 'variant_label', v_label,
      'is_preorder', v_mode = 'preventa');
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
    if coalesce((v_item->>'is_preorder')::boolean, false) then
      -- Preventa: sin stock que apartar; el renglón queda en Principal
      -- marcado is_preorder y cuenta para la meta mientras el pedido
      -- no se cancele.
      select id into v_branch from public.branches
        where business_id = v_biz.id and is_active
        order by (name = 'Principal') desc, created_at limit 1;
      if v_branch is null then
        raise exception 'Esta tienda no está disponible';
      end if;
      insert into public.online_order_items
        (order_id, business_id, branch_id, variant_id, product_name,
         variant_label, qty, unit_price, is_preorder)
      values (v_order, v_biz.id, v_branch, v_variant,
              v_item->>'product_name', v_item->>'variant_label', v_left,
              (v_item->>'unit_price')::numeric, true);
      continue;
    end if;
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
    'has_preorder', coalesce((
      select bool_or((l->>'is_preorder')::boolean)
      from jsonb_array_elements(v_lines) l), false),
    'expires_at', now() + make_interval(hours => c_hold_hours));
end;
$$;
revoke all on function public.create_online_order(text, text, text, jsonb, jsonb) from public;
grant execute on function public.create_online_order(text, text, text, jsonb, jsonb) to anon, authenticated;

-- ===== 5. Lista de pedidos con preventa (recrea la de 0035) =====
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
      'has_preorder', exists (
        select 1 from public.online_order_items pi
        where pi.order_id = o.id and pi.is_preorder),
      'total', o.total, 'paid', coalesce(pay.paid, 0),
      'balance', o.total - coalesce(pay.paid, 0),
      'expires_at', o.expires_at, 'sale_id', o.sale_id, 'notes', o.notes,
      'created_at', o.created_at,
      'items', coalesce((
        select jsonb_agg(jsonb_build_object(
          'product_name', g.product_name, 'variant_label', g.variant_label,
          'qty', g.qty, 'unit_price', g.unit_price, 'is_preorder', g.is_preorder)
          order by g.product_name, g.variant_label)
        from (
          select i.product_name, i.variant_label, sum(i.qty) as qty, i.unit_price,
                 i.is_preorder
          from public.online_order_items i where i.order_id = o.id
          group by i.product_name, i.variant_label, i.unit_price, i.is_preorder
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

-- ===== 6. Cancelar/entregar con preventa (recrea la de 0035) =====
create or replace function public.set_online_order_status(p_order uuid, p_status text)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare
  o public.online_orders%rowtype; it record; pay record;
  v_paid numeric; v_balance numeric; v_branch uuid; v_customer uuid;
  v_sale uuid; v_ticket integer; v_item_id uuid; v_cost numeric; v_known boolean;
  v_method uuid; v_kind text; v_has_preorder boolean;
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
    for it in select * from public.online_order_items
              where order_id = o.id and not is_preorder loop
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

  select exists (select 1 from public.online_order_items
                 where order_id = o.id and is_preorder) into v_has_preorder;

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
                 else '' end ||
            case when v_has_preorder then ' · Preventa' else '' end, 300))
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

-- ===== 7. Seguimiento con preventa (recrea la de 0035) =====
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
        'qty', i.qty, 'unit_price', i.unit_price, 'is_preorder', i.is_preorder)
        order by i.product_name, i.variant_label)
      from (
        select product_name, variant_label, sum(qty) as qty, unit_price, is_preorder
        from public.online_order_items
        where order_id = o.id
        group by product_name, variant_label, unit_price, is_preorder
      ) i
    ), '[]'::jsonb),
    'has_preorder', exists (
      select 1 from public.online_order_items pi
      where pi.order_id = o.id and pi.is_preorder),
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

-- ===== 8. Resumen de preventas para el admin =====
-- Progreso por producto y, si cerró sin meta, pedidos con anticipo por
-- devolver. Solo negocio al que el usuario tiene acceso.
create or replace function public.list_preorder_summary(p_business uuid)
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare v_result jsonb;
begin
  if (select auth.uid()) is null or not private.has_business_access(p_business) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  perform public.release_expired_online_orders();
  select coalesce(jsonb_agg(row_data order by closes_at nulls last, product_name),
                  '[]'::jsonb)
    into v_result
  from (
    select p.preorder_closes_at as closes_at, p.name as product_name,
      jsonb_build_object(
        'product_id', p.id,
        'product_name', p.name,
        'image_url', p.image_url,
        'published', p.online_published,
        'goal', p.preorder_goal,
        'reserved', coalesce(res.reserved, 0),
        'closes_at', p.preorder_closes_at,
        'goal_reached', p.preorder_goal is not null
          and coalesce(res.reserved, 0) >= p.preorder_goal,
        'closed', p.preorder_closes_at is not null
          and p.preorder_closes_at <= now(),
        'refunds', case
          when p.preorder_closes_at is not null
               and p.preorder_closes_at <= now()
               and (p.preorder_goal is null
                    or coalesce(res.reserved, 0) < p.preorder_goal)
          then coalesce((
            select jsonb_agg(jsonb_build_object(
              'order_id', r.id, 'folio', r.folio,
              'customer_name', r.customer_name,
              'customer_phone', r.customer_phone,
              'paid', r.paid, 'total', r.total) order by r.created_at)
            from (
              select o.id, o.folio, o.customer_name, o.customer_phone,
                     o.total, o.created_at,
                     coalesce(sum(pay.amount), 0) as paid
              from public.online_orders o
              left join public.online_order_payments pay on pay.order_id = o.id
              where o.business_id = p_business
                and o.status in ('nuevo','apartado','pagado','enviado')
                and exists (
                  select 1 from public.online_order_items i
                  join public.product_variants pv on pv.id = i.variant_id
                  where i.order_id = o.id and i.is_preorder
                    and pv.product_id = p.id)
              group by o.id, o.folio, o.customer_name, o.customer_phone,
                       o.total, o.created_at
              having coalesce(sum(pay.amount), 0) > 0
            ) r
          ), '[]'::jsonb)
          else '[]'::jsonb
        end
      ) as row_data
    from public.products p
    left join lateral (
      select sum(i.qty)::integer as reserved
      from public.online_order_items i
      join public.online_orders o on o.id = i.order_id and o.status <> 'cancelado'
      join public.product_variants pv on pv.id = i.variant_id
      where pv.product_id = p.id and i.is_preorder
    ) res on true
    where p.business_id = p_business
      and p.sale_mode = 'preventa' and p.is_active
  ) x;
  return v_result;
end;
$$;
revoke all on function public.list_preorder_summary(uuid) from public;
grant execute on function public.list_preorder_summary(uuid) to authenticated;

-- ===== Verificación (correr aparte, no forma parte de la migración) =====
-- select sale_mode, count(*) from public.products group by sale_mode;
-- select public.get_public_catalog('modas-sophie') -> 'products';
-- select count(*) from public.online_order_items where is_preorder;
