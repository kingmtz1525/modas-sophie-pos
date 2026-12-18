-- MODAS SOPHIE POS | Migración 0031: arreglo de list_online_orders (2026-12-18)
-- La 0030 traía agregados anidados en items (sum dentro de jsonb_agg con
-- group by) y Postgres lo rechaza (42803): la lista de pedidos no cargaba.
-- Se reagrupa primero en subconsulta y luego se agrega. Mismo resultado.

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

