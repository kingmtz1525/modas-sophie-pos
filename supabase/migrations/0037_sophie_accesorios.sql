-- MODAS SOPHIE POS | Migración 0037: tercer negocio SOPHIE ACCESORIOS (2026-12-18)
-- Accesorios para micros/transporte público (Nissan Urvan, NV350, Toyota
-- Hiace, microbuses Ford/Chevrolet), venta solo en línea + preventa para
-- compañeros choferes. Idempotente: correrla dos veces no duplica nada.
-- El dueño entra por private.is_owner(); igual se le deja asignación total.
-- Los métodos de pago los siembra el trigger seed_payment_methods al crear
-- el negocio; el insert con on conflict cubre si el negocio ya existía.

do $$
declare
  v_biz uuid;
  v_branch uuid;
begin
  insert into public.businesses (name, slug, accent_color, is_active, allow_exchanges, phone)
  values ('SOPHIE ACCESORIOS', 'sophie-accesorios', '#0369a1', true, true, '771 755 39 67')
  on conflict (slug) do nothing;
  select id into v_biz from public.businesses where slug = 'sophie-accesorios';

  insert into public.branches (business_id, name, address, is_active)
  values (v_biz, 'Principal', '', true)
  on conflict (business_id, name) do nothing;
  select id into v_branch from public.branches
   where business_id = v_biz and name = 'Principal';

  insert into public.assignments
    (user_id, business_id, branch_id, role, is_active, can_discount, can_collect_payments)
  values ('660b1681-f8b5-4508-b018-154ef579d31d', v_biz, v_branch, 'cashier', true, true, true)
  on conflict (user_id, branch_id) do nothing;

  insert into public.branch_counters (branch_id, last_ticket)
  values (v_branch, 0)
  on conflict (branch_id) do nothing;

  insert into public.payment_methods (business_id, name, kind) values
    (v_biz, 'Efectivo', 'cash'),
    (v_biz, 'Tarjeta', 'card'),
    (v_biz, 'Transferencia', 'transfer')
  on conflict (business_id, name) do nothing;

  insert into public.business_payment_info (business_id)
  values (v_biz)
  on conflict (business_id) do nothing;

  insert into public.delivery_zones (business_id, name, method, fee, sort_order) values
    (v_biz, 'Punto acordado', 'punto', 0, 1),
    (v_biz, 'Domicilio Tulancingo', 'domicilio', 0, 2),
    (v_biz, 'Domicilio Cuautepec', 'domicilio', 0, 3),
    (v_biz, 'Paquetería (costo por confirmar)', 'paqueteria', 0, 4)
  on conflict (business_id, name) do nothing;

  insert into public.categories (business_id, name) values
    (v_biz, 'Nissan Urvan'),
    (v_biz, 'Nissan NV350'),
    (v_biz, 'Toyota Hiace'),
    (v_biz, 'Microbús Ford'),
    (v_biz, 'Microbús Chevrolet'),
    (v_biz, 'Interior'),
    (v_biz, 'Exterior'),
    (v_biz, 'Iluminación'),
    (v_biz, 'Espejos y cristales'),
    (v_biz, 'Asientos y tapicería'),
    (v_biz, 'Eléctrico y sonido'),
    (v_biz, 'Herramienta y limpieza')
  on conflict (business_id, name) do nothing;
end $$;

-- ===== Folio SA-XXXXXX (recrea create_online_order de 0036, misma firma) =====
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
                              when 'sophie-phone' then 'SP'
                              when 'sophie-accesorios' then 'SA' else 'PD' end;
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

-- ===== Verificación (correr aparte, no forma parte de la migración) =====
-- select name, slug, accent_color, phone from public.businesses order by name;
-- select count(*) as categorias from public.categories c
--   join public.businesses b on b.id = c.business_id where b.slug = 'sophie-accesorios';
-- select z.name, z.method, z.fee from public.delivery_zones z
--   join public.businesses b on b.id = z.business_id
--  where b.slug = 'sophie-accesorios' order by z.sort_order;
-- select public.get_public_catalog('sophie-accesorios') -> 'business' as negocio;
