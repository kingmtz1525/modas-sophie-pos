-- MODAS SOPHIE POS | Migración 0030: pedidos y apartados en línea (fase 2, 2026-12-18)
--
-- Fase 1 dejó la vitrina pública y el pedido viajaba solo como mensaje de
-- WhatsApp. Esta migración registra el pedido en la base:
-- 1. online_orders / online_order_items / online_order_payments. La escritura
--    es solo por RPCs security definer; authenticated solo lee (RLS por
--    acceso al negocio) y anon no lee las tablas.
-- 2. La reserva descuenta stock_levels al crear el pedido, así Venta y la
--    tienda lo respetan sin tocar create_sale. Cancelar o vencer devuelve
--    el stock a la misma sucursal de donde salió (por eso cada renglón
--    guarda branch_id). Entregar NO vuelve a descontar.
-- 3. Movimientos de inventario con tipos nuevos online_reserve_out /
--    online_release_in, para que el historial explique el descuento.
-- 4. Al entregar se crea la venta real (sales + sale_items + sale_item_costs
--    + sale_payments) en la sucursal Principal, sin caja: sales.session_id
--    pasa a nullable (las ventas de local siguen exigiendo caja en
--    create_sale). Los abonos del pedido son los pagos de esa venta, no se
--    duplican; el saldo que quede al entregar queda como crédito del
--    cliente (se busca/crea en Clientes por teléfono). Así entra a Ventas,
--    reportes y MIS FINANZAS una sola vez.
-- Decisiones por defecto de César (fase 2): el apartado se guarda 24 horas
-- sin anticipo y luego se libera solo; anticipo sugerido 50% (solo lo
-- muestra la tienda, se puede registrar cualquier monto).

-- ===== 1. Tablas de pedidos en línea =====
create table if not exists public.online_orders (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete restrict,
  folio text not null check (length(trim(folio)) between 3 and 20),
  customer_name text not null check (length(trim(customer_name)) between 2 and 80),
  customer_phone text not null check (customer_phone ~ '^[0-9]{10}$'),
  status text not null default 'nuevo'
    check (status in ('nuevo','apartado','pagado','enviado','entregado','cancelado')),
  total numeric(12,2) not null check (total > 0),
  expires_at timestamptz,
  sale_id uuid references public.sales(id) on delete restrict,
  notes text not null default '' check (length(notes) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, folio)
);
create index if not exists online_orders_business_status_idx
  on public.online_orders (business_id, status, created_at desc);
create index if not exists online_orders_phone_idx
  on public.online_orders (business_id, customer_phone, status);

create table if not exists public.online_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.online_orders(id) on delete restrict,
  business_id uuid not null,
  branch_id uuid not null,
  variant_id uuid not null,
  product_name text not null check (length(product_name) between 1 and 120),
  variant_label text not null default '' check (length(variant_label) <= 80),
  qty integer not null check (qty between 1 and 10),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  created_at timestamptz not null default now()
);
create index if not exists online_order_items_order_idx
  on public.online_order_items (order_id);

create table if not exists public.online_order_payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.online_orders(id) on delete restrict,
  business_id uuid not null,
  amount numeric(12,2) not null check (amount > 0),
  method text not null check (method in ('transferencia','efectivo','tarjeta')),
  note text not null default '' check (length(note) <= 200),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists online_order_payments_order_idx
  on public.online_order_payments (order_id);

alter table public.online_orders enable row level security;
alter table public.online_order_items enable row level security;
alter table public.online_order_payments enable row level security;

revoke all on public.online_orders, public.online_order_items, public.online_order_payments
  from anon, authenticated;
grant select on public.online_orders, public.online_order_items, public.online_order_payments
  to authenticated;

drop policy if exists online_orders_select on public.online_orders;
create policy online_orders_select on public.online_orders
  for select to authenticated
  using ((select private.has_business_access(business_id)));
drop policy if exists online_order_items_select on public.online_order_items;
create policy online_order_items_select on public.online_order_items
  for select to authenticated
  using ((select private.has_business_access(business_id)));
drop policy if exists online_order_payments_select on public.online_order_payments;
create policy online_order_payments_select on public.online_order_payments
  for select to authenticated
  using ((select private.has_business_access(business_id)));

-- ===== 2. Ajustes a tablas existentes =====
-- Venta en línea sin caja física (create_sale sigue exigiendo caja abierta).
alter table public.sales alter column session_id drop not null;

-- Tipos de movimiento para la reserva/devolución en línea.
alter table public.inventory_movements
  drop constraint if exists inventory_movements_movement_type_check;
alter table public.inventory_movements
  add constraint inventory_movements_movement_type_check
  check (movement_type in ('initial','purchase_in','adjustment','sale_out',
    'sale_return_in','sale_cancel_in','transfer_out','transfer_in',
    'exchange_in','exchange_out','online_reserve_out','online_release_in'));

-- Mueve stock de una sucursal y deja movimiento, igual que
-- private.apply_stock_movement pero sin exigir variante activa: al liberar
-- un apartado la variante pudo desactivarse y el stock debe volver igual.
create or replace function private.online_stock_move(
  p_branch uuid, p_variant uuid, p_delta integer, p_type text, p_note text)
returns void
language plpgsql security definer set search_path to ''
as $$
declare v_biz uuid; v_qty integer; v_new integer;
begin
  select business_id into v_biz from public.branches where id = p_branch;
  insert into public.stock_levels (branch_id, variant_id, business_id, quantity)
    values (p_branch, p_variant, v_biz, 0)
    on conflict (branch_id, variant_id) do nothing;
  select quantity into v_qty from public.stock_levels
    where branch_id = p_branch and variant_id = p_variant for update;
  v_new := v_qty + p_delta;
  if v_new < 0 then
    raise exception 'Existencias insuficientes' using errcode = '23514';
  end if;
  update public.stock_levels set quantity = v_new, updated_at = now()
    where branch_id = p_branch and variant_id = p_variant;
  insert into public.inventory_movements
    (business_id, branch_id, variant_id, movement_type, quantity_delta,
     quantity_after, note, created_by)
  values (v_biz, p_branch, p_variant, p_type, p_delta, v_new,
          coalesce(p_note, ''), (select auth.uid()));
end;
$$;
revoke all on function private.online_stock_move(uuid, uuid, integer, text, text) from public;

-- ===== 3. Liberar apartados vencidos sin anticipo =====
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

-- ===== 4. Catálogo público: primero libera vencidos (recrea la de 0029) =====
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

-- ===== 5. Crear pedido desde la tienda (anon) =====
-- p_items: [{"variant_id": uuid, "qty": int}, ...]. El precio y el stock se
-- validan en el servidor; el cliente no manda precios.
create or replace function public.create_online_order(
  p_slug text, p_name text, p_phone text, p_items jsonb)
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
  v_total numeric := 0; v_order uuid; v_folio text; v_prefix text;
  v_stock integer; v_left integer; alloc record; v_try integer;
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
    v_total := v_total + round(v_price * v_qty, 2);
    v_lines := v_lines || jsonb_build_object(
      'variant_id', v_variant, 'qty', v_qty, 'unit_price', v_price,
      'product_name', v_pname, 'variant_label', v_label);
  end loop;
  if v_total <= 0 then raise exception 'Tu pedido no es válido, revisa los productos'; end if;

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
    (business_id, folio, customer_name, customer_phone, status, total, expires_at)
  values (v_biz.id, v_folio, v_name, v_phone, 'nuevo', v_total,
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
    'id', v_order, 'folio', v_folio, 'total', v_total,
    'expires_at', now() + make_interval(hours => c_hold_hours));
end;
$$;
revoke all on function public.create_online_order(text, text, text, jsonb) from public;
grant execute on function public.create_online_order(text, text, text, jsonb) to anon, authenticated;

-- ===== 6. RPCs de administración =====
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

create or replace function public.register_online_payment(
  p_order uuid, p_amount numeric, p_method text, p_note text default '')
returns jsonb
language plpgsql security definer set search_path to ''
as $$
declare o public.online_orders%rowtype; v_paid numeric; v_status text;
begin
  select * into o from public.online_orders where id = p_order for update;
  if not found or (select auth.uid()) is null
     or not private.has_business_access(o.business_id) then
    raise exception 'Operación no permitida' using errcode = '42501';
  end if;
  if o.status in ('cancelado','entregado') then
    raise exception 'Este pedido ya está % y no acepta abonos', o.status;
  end if;
  if p_method not in ('transferencia','efectivo','tarjeta') then
    raise exception 'Método de pago no válido';
  end if;
  select coalesce(sum(amount), 0) into v_paid
    from public.online_order_payments where order_id = o.id;
  if p_amount is null or p_amount <= 0 or round(p_amount, 2) > o.total - v_paid then
    raise exception 'El abono no puede pasar del saldo de %', o.total - v_paid;
  end if;
  insert into public.online_order_payments
    (order_id, business_id, amount, method, note, created_by)
  values (o.id, o.business_id, round(p_amount, 2), p_method,
          left(trim(coalesce(p_note, '')), 200), (select auth.uid()));
  v_paid := v_paid + round(p_amount, 2);
  -- Con anticipo el apartado ya no vence; al saldar queda pagado. Si ya iba
  -- en camino se conserva 'enviado'.
  v_status := case
    when o.status = 'enviado' then 'enviado'
    when v_paid >= o.total then 'pagado'
    else 'apartado' end;
  update public.online_orders
    set status = v_status, expires_at = null, updated_at = now()
    where id = o.id;
  perform private.audit('online_payment', 'online_orders', o.id, o.business_id, null,
    jsonb_build_object('folio', o.folio, 'amount', round(p_amount, 2),
                       'method', p_method, 'paid', v_paid));
  return jsonb_build_object('status', v_status, 'paid', v_paid,
                            'balance', o.total - v_paid);
end;
$$;
revoke all on function public.register_online_payment(uuid, numeric, text, text) from public;
grant execute on function public.register_online_payment(uuid, numeric, text, text) to authenticated;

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
            'Cliente de pedido en línea ' || o.folio)
    returning id into v_customer;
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
          left('Pedido en línea ' || o.folio, 300))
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

-- ===== Verificación (correr aparte, no forma parte de la migración) =====
-- select count(*) from public.online_orders;            -- 0 al aplicar
-- select public.create_online_order('no-existe','Ana','7711234567','[]');
--   Esperado: error 'Esta tienda no está disponible'.
-- select public.get_public_catalog('modas-sophie');     -- JSON como en 0029
-- select is_nullable from information_schema.columns
--   where table_name = 'sales' and column_name = 'session_id';  -- YES
