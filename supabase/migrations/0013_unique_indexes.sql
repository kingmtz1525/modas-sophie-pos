-- MODAS SOPHIE POS | Migración 0013: índices únicos insensibles a mayúsculas (AUD-26/27)
--
-- Cómo aplicar: en el panel de Supabase abre el Editor SQL, crea una consulta nueva,
-- pega todo este archivo y pulsa Run. No borra ningún dato existente.
--
-- Qué corrige:
-- Evita duplicados que fragmentan el historial: dos categorías, proveedores o
-- métodos de pago con el mismo nombre (sin importar mayúsculas o espacios),
-- dos clientes con el mismo teléfono en la misma sucursal, dos compras con la
-- misma factura del mismo proveedor, y dos variantes del mismo producto con
-- la misma talla y color.
--
-- Por qué es seguro aplicarla ahora (verificado en la base en vivo, 2026-12-02):
-- las consultas de reconocimiento Q3–Q8 no encontraron ningún grupo duplicado
-- en ninguna de estas tablas (0 filas en todas), así que ningún índice va a
-- fallar por datos existentes. La tabla sales está vacía (0 ventas), por lo
-- que el backfill de la migración 0008 no tiene nada que corregir.
--
-- Los índices usan lower(trim(...)) para que 'Blusa' y ' blusa ' cuenten como
-- el mismo nombre. Son IF NOT EXISTS, así que volver a correr el archivo no
-- hace nada.

-- Categorías: un nombre por negocio.
create unique index if not exists ux_categories_biz_name
  on public.categories (business_id, (lower(trim(name))));

-- Proveedores: un nombre por negocio.
create unique index if not exists ux_suppliers_biz_name
  on public.suppliers (business_id, (lower(trim(name))));

-- Métodos de pago: un nombre por negocio.
create unique index if not exists ux_payment_methods_biz_name
  on public.payment_methods (business_id, (lower(trim(name))));

-- Clientes: un teléfono por sucursal (solo cuando el teléfono no está vacío).
create unique index if not exists ux_customers_branch_phone
  on public.customers (branch_id, (lower(trim(phone))))
  where phone is not null and trim(phone) <> '';

-- Compras: una factura por proveedor y negocio (solo cuando hay referencia).
create unique index if not exists ux_purchases_invoice
  on public.purchases (business_id, supplier_id, (lower(trim(invoice_ref))))
  where invoice_ref is not null and trim(invoice_ref) <> '';

-- Variantes: una talla+color por producto.
create unique index if not exists ux_variants_product_size_color
  on public.product_variants (product_id, (lower(trim(size))), (lower(trim(color))));
