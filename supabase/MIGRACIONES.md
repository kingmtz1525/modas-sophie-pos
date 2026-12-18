# Migraciones de la base de datos

## Cómo aplicar una migración nueva

1. Entra a [Supabase](https://supabase.com) → proyecto **modas-sophie-pos** → **SQL Editor**.
2. Crea una consulta nueva, pega el archivo completo de `supabase/migrations/XXXX_*.sql` y pulsa **Run**.
3. Si dice **"Success. No rows returned"**, la migración quedó aplicada.
4. Aplica las migraciones **en orden** (0008, 0009, 0010, 0011, 0012…): cada una puede depender de la anterior.
5. Ojo: el editor de Supabase a veces inserta un paréntesis de cierre de más al pegar; si Run falla con un error de sintaxis en un `)`, revisa el texto pegado antes de concluir que el archivo está mal.

Estado (diciembre 2026):

- `0006_delete_product_category.sql` — aplicada.
- `0007_display_name.sql` — aplicada.
- `0008_cancelled_sales.sql` — aplicada el 2026-12-02 (en 3 partes: process_return, owner_report, backfill; 0 filas que corregir).
- `0009_audit_and_rls.sql` — aplicada el 2026-12-02.
- `0010_exchange_and_dates.sql` — aplicada el 2026-12-02.
- `0011_void_purchase_expense.sql` — aplicada el 2026-12-02.
- `0012_received_change_deletes_variant.sql` — aplicada el 2026-12-02.
- `0013_unique_indexes.sql` — aplicada el 2026-12-02.
- `0014_delete_product_initial_movements.sql` — aplicada el 2026-12-02 (corrige AUD-25: delete_product borra los movimientos 'initial' para que la FK no impida el borrado de un producto con stock; hallazgo de la segunda auditoría, verificado con `pg_get_functiondef`).
- `0015_second_audit_round.sql` — aplicada el 2026-12-02 (AUD-03: triggers de auditoría en categorías y clientes; AUD-36: créditos visibles aunque el cliente esté desactivado; AUD-39: efectivo esperado y diferencia solo para el dueño). Nota: el primer intento falló con un error sobre `c.total` que no existe en el archivo (el editor había ejecutado otro contenido); se aplicó en 3 partes (triggers / vistas / funciones) con verificación por parte, como con la 0008.
- `0016_tickets_bucket.sql` — aplicada el 2026-12-03: bucket público "tickets" para los PDF de tickets que se envían por SMS (la app genera el PDF en el teléfono y lo sube; el link se manda por mensaje).
- `0017_void_purchase_reverts_costs.sql` — aplicada el 2026-12-03: AUD-04, void_purchase revierte también los costos de variante al de la compra vigente más reciente (antes solo revertía el stock). Verificado: la definición de void_purchase contiene 'costs_reverted'. Compras en vivo: 0 (la app aún no se usa), costos de variante: 4.
- `0018_min_price_quick_sale.sql` — aplicada y verificada el 2026-12-03: AUD-68, create_sale exige precio unitario mínimo de $5 en las líneas de venta rápida (artículos sin variante, precio escrito a mano). Verificado: la sobrecarga de 10 parámetros contiene el mensaje 'El precio mínimo de una venta rápida es $5' (la de 8 parámetros, que la app no usa, no lo tiene); ventas en vivo: 0.
- `0019_error_reports.sql` — aplicada y verificada el 2026-12-03: AUD-61, tabla `error_reports` para el reporte remoto de errores (cada teléfono envía sus fallos con negocio, sucursal y empleado; solo el dueño puede verlos y borrarlos en Auditoría). Verificado: la tabla existe (1) y tiene las 3 políticas (error_reports_insert_auth, error_reports_select_owner, error_reports_delete_owner).
- `0020_business_phone.sql` — aplicada y verificada el 2026-12-03: agrega `phone` a `businesses` (771 755 39 67 para los dos negocios) para imprimirlo en el ticket; la política de cambios de 7 días va en el código, no en la base. Verificado: los 2 negocios tienen phone = '771 755 39 67'.
- `0021_delete_product_any_movements.sql` — aplicada y verificada el 2026-12-03 ~21:33 CST: `delete_product` y `delete_variant` ya no bloquean el borrado por movimientos de inventario (alta inicial, ajustes de stock); solo bloquean las ventas, los cambios, las compras y los traspasos. Los movimientos se borran con el producto/variante y la eliminación queda en la auditoría. Verificado: ambas funciones ya no contienen `movement_type` en su definición. No se borró ni modificó ningún dato al aplicarla.
- `0022_card_surcharge.sql` — aplicada (diciembre 2026): recargo opcional por pago con tarjeta. `payment_methods` gana `fee_percent`, `fee_fixed`, `fee_iva` (Clip 2.99% + $1 + IVA, Stori 2.8% + IVA); `sales` gana `surcharge_amount` y `fee_amount`; el CHECK `sales_check` pasa a `total = subtotal - discount + surcharge_amount`; `create_sale` (sobrecarga de 10 parámetros, la que usa la app) gana `p_surcharge` y calcula la comisión por renglón de pago. (Se hizo DROP de la sobrecarga de 10 parámetros antes de crear la de 11, porque `create or replace` no puede agregar un parámetro.)
- `0023_variant_sku_manual.sql` — aplicada y verificada el 2026-12-10 ~12:39 CST: el SKU lo escribe el dueño, nunca se genera solo. `update_variant` ya no agrega `-2`, `-3…` cuando el SKU choca con otro: ahora rechaza con `El SKU % ya existe en este negocio` para que el dueño escriba otro. La app (Catálogo) tampoco genera SKUs: el campo es obligatorio y se escribe a mano, y en "Varias a la vez" cada variante trae su campo SKU en la lista. Verificado: `pg_get_functiondef` contiene `ya existe en este negocio` y ya no contiene `v_try`. No se borró ni modificó ningún dato al aplicarla. Publicada en el mismo cambio (commit fb1dac4).
- `0024_sku_optional.sql` — aplicada y verificada el 2026-12-10 ~13:30 CST: el SKU es opcional. `product_variants.sku` acepta NULL (sin código); el UNIQUE permite varios NULL y el CHECK vigente pasa con NULL. `create_product` y `update_variant` ya no exigen SKU: solo lo validan (máx. 60) y rechazan el choque cuando sí trae código. La app ya no pide el SKU en ningún formulario (queda como campo opcional) y Venta, Inventario, Compras, Cambios, Auditoría y Cartulinas tratan el NULL sin romperse. Verificado: `is_nullable = YES` para `product_variants.sku`, y `pg_get_functiondef` de `create_product` ya no contiene `Cada variante necesita un SKU` y el de `update_variant` ya no contiene `SKU no válido`. No se borró ni modificó ningún dato al aplicarla. Publicada en el mismo cambio (commit a78a066).
- `0025_fix_exchange_return_delete.sql` — aplicada y verificada el 2026-12-11: arreglos de la auditoría funcional. `create_exchange` reescrita con el cuerpo correcto (la versión en la base estaba rota y los cambios fallaban); `process_return` (7 argumentos) marca la venta como `cancelled` solo cuando es cancelación, con backfill de la venta que había quedado mal marcada; `cash_totals` ya no descuenta dos veces la venta cancelada del efectivo esperado; `delete_variant` comprueba la existencia por id (antes fallaba al borrar variantes sin SKU); `has_password_session` acepta el `amr` como objetos y como textos.
- `0026_commission_abonos_cambios.sql` — aplicada y verificada el 2026-12-11: la comisión de tarjeta también aplica en abonos de crédito y en la diferencia a pagar de un cambio, con el mismo interruptor apagado por defecto. Se separan base, recargo, cobrado y comisión (`credit_payments` y `sale_exchanges`/`sale_exchange_payments` ganan columnas); el servidor valida que el recargo sea 0 o el cálculo exacto (`private.method_fee`/`private.gross_up_surcharge`); `cash_totals` y `owner_report` cuentan lo cobrado. El recargo no se devuelve en cancelaciones.
- `0027_limpieza_funciones_viejas.sql` — aplicada el 2026-12-11: limpieza de sobrecargas viejas que ningún cliente llama (auditoría de código basura aprobada por César). DROP de `public.create_sale` de 8 parámetros (la viva es la de 11 con `p_surcharge`), `public.owner_report` de 3 parámetros (la viva es la de 5), `private.process_return` de 5 argumentos (la viva es la de 7) y `public.unlock_my_pin()` (sin llamadores). No se tocó ningún dato.

- `0028_arreglos_lista_b.sql` — aplicada el 2026-12-11 (arreglos de la lista B aprobados por César; verificada: create_exchange una sola firma de 9 parámetros y bucket tickets public=false): `create_exchange` gana `p_owner_override boolean default false` (9 parámetros; DROP de la firma de 8 de la 0026) y aplica la política impresa de 7 días calendario en America/Mexico_City desde la compra; pasado el plazo solo el dueño puede autorizar y queda en auditoría. `close_cash_session` (misma firma) recupera el registro en `audit_log` que la 0015 perdió, con cajero y quién cerró (el dueño ya podía cerrar cajas ajenas y se guarda `closed_by`). El bucket `tickets` pasa a privado: el link del PDF por SMS ahora es firmado y caduca a los 90 días; los links públicos viejos dejan de abrir. No se borra ningún dato.

- `0029_catalogo_publico.sql` — aplicada y verificada 2026-12-17 (fase 1 de venta en línea aprobada por César, para los dos negocios; get_public_catalog('modas-sophie') devolvió el negocio con products [] y slug inexistente NULL): `products` gana `online_published`, `online_featured`, `online_price` (opcional, vacío = precio normal) e `image_url`, todo apagado/vacío por defecto; bucket público `product-photos` (lectura pública, solo el dueño sube/cambia/borra); RPC pública `get_public_catalog(slug)` para anon con productos publicados y activos con existencia, variantes activas con stock > 0 sumado entre sucursales, disponibilidad `low`/`ok` y `max_qty` como tope del carrito, sin costos ni SKU. La RLS de products/variants no cambia. Verificación al final del archivo.

- `0030_pedidos_en_linea.sql` — aplicada y verificada 2026-12-18 en 3 partes (fase 2 aprobada por César; pedidos 0, catálogo OK, session_id nullable): tablas `online_orders`, `online_order_items` (con `branch_id` para devolver el stock a la misma sucursal) y `online_order_payments`, lectura solo authenticated con acceso al negocio y escritura solo por RPCs. La reserva descuenta `stock_levels` al crear el pedido (movimientos `online_reserve_out`/`online_release_in`); sin anticipo vence a las 24 horas y `release_expired_online_orders()` lo cancela devolviendo el stock (se llama desde `get_public_catalog`, recreada, y `list_online_orders`). RPC pública `create_online_order` para anon con validación de nombre/teléfono, precio del servidor, folio MS-/SP-XXXXXX y límites anti-abuso (20 líneas, 10 pzas por línea, 3 pedidos `nuevo` por teléfono). Admin: `list_online_orders`, `register_online_payment` (apartado al primer abono, pagado al saldar, ya no vence con anticipo) y `set_online_order_status` (enviado/entregado/cancelado); al entregar crea la venta real en Principal sin caja (`sales.session_id` pasa a nullable; `create_sale` sigue exigiendo caja), los abonos son los pagos de la venta y el saldo queda a crédito del cliente buscado/creado por teléfono, sin volver a descontar stock. Verificación al final del archivo.
- `0035_crecimiento.sql` — aplicada y verificada 2026-12-18 (cupones 0, envío gratis null, validate_coupon rechaza código inexistente): tabla `coupons` (código único por negocio, percent/fixed, compra mínima, usos máximos, vigencia; lectura authenticated, CRUD solo dueño `save_coupon`/`delete_coupon`, borrar usado lo desactiva) y RPC pública `validate_coupon(slug, código, subtotal)` sin consumir. `online_orders` gana `coupon_code`/`discount` (total = subtotal - descuento + envío; total puede ser 0 con cupón 100%). `create_online_order` revalida el cupón con lock (viaja en `p_delivery.coupon_code`, firma intacta), consume un uso y aplica envío gratis a domicilio si productos menos descuento alcanza `free_shipping_from` (columna nueva en `business_payment_info`, null = apagado; `save_payment_info` recreada con ese parámetro y `get_public_catalog` expone el umbral). Cancelar o vencer devuelve el uso del cupón; `list_online_orders`/`get_order_status` incluyen cupón y descuento; la nota de la venta al entregar anota el cupón. `list_online_customers` agrupa clientes en línea por teléfono (pedidos, entregados, comprado, saldo pendiente, último pedido). Verificación al final del archivo.
- `0034_pagos_confianza.sql` — aplicada y verificada 2026-12-18 (2 semillas vacías, payment_info {} en catálogo, get_order_status entregado con teléfono correcto y null con incorrecto): tabla `business_payment_info` (banco, titular, CLABE 18, tarjeta 16, link https, instrucciones; semillas vacías; lectura authenticated con acceso, escritura solo dueño por `save_payment_info` con validaciones; lo capturado se muestra PÚBLICO en la tienda). `get_public_catalog` incluye `payment_info` solo con campos no vacíos. RPC pública `get_order_status(folio, teléfono)` para el seguimiento /pedido/:folio: exige folio exacto + WhatsApp de 10 dígitos, sin coincidencia devuelve null, no expone dirección. Verificación al final del archivo.
- `0033_arreglo_entrega_envio.sql` — aplicada y verificada 2026-12-18: recrea set_online_order_status con subtotal = total en la venta (sales_check exige total = subtotal - descuento + recargo); probado entregando MS-5E6Z7A, venta #13 $40 con crédito $20.
- `0031_arreglo_lista_pedidos.sql` — aplicada 2026-12-18: recrea `list_online_orders` reagrupando items en subconsulta (la 0030 traía agregados anidados, error 42803, y la lista de pedidos no cargaba en vivo).
- `0032_entregas_envios.sql` — aplicada y verificada 2026-12-18 (8 zonas semilla en $0, catálogo devuelve delivery_zones): tabla `delivery_zones` con método punto/domicilio/paquetería y semillas en $0 por negocio (Punto acordado, Domicilio Tulancingo, Domicilio Cuautepec, Paquetería costo por confirmar), lectura authenticated y edición solo dueño por RPC (`save_delivery_zone`/`delete_delivery_zone`, borrar zona usada la desactiva); `get_public_catalog` incluye `delivery_zones` activas. `online_orders` gana subtotal y campos de entrega (método, zona, costo, dirección, referencia, paquetería, guía), total = subtotal + envío, backfill subtotal=total. `create_online_order` gana `p_delivery` jsonb con default (la firma vieja de 4 parámetros sigue funcionando como punto acordado), valida dirección en domicilio/paquetería y toma el costo de la zona en el servidor. `update_online_order_delivery` ajusta costo/guía/dirección antes de entregar recalculando total y estado. `list_online_orders` incluye entrega e historial del cliente por teléfono. Al entregar, la venta lleva subtotal = total con envío (sales_check, corregido en 0033), nota con el envío y dirección guardada en la ficha del cliente. Verificación al final del archivo.

## schema.sql (AUD-28)

`supabase/schema.sql` quedó regenerado desde la base de datos en vivo el
2026-12-03 por el respaldo automático (commit `c2bdde8`): ya incluye las
migraciones 0006–0015 aplicadas. AUD-28 queda cerrado. Las migraciones
numeradas siguen siendo la fuente de verdad de cada cambio: no se edita
`schema.sql` a mano.

## Pendientes que no se resuelven con código (auditoría 2026-12-02)

- **AUD-31 (offline):** CERRADO el 2026-12-03 (ronda 4): la app ya vende sin conexión con snapshot del catálogo y cola de ventas que se sincroniza sola al volver el internet.
- **AUD-34 (MFA):** verificado en el panel el 2026-12-02 — el segundo factor
  TOTP está activado para la cuenta del dueño. Sin acción pendiente.
- **AUD-43 (respaldo):** CERRADO el 2026-12-03: prueba de restauración en un proyecto de prueba aparte — las 11 cantidades coincidieron con producción y las funciones clave están; el proyecto de prueba ya se borró.
- **AUD-52 (dueño por negocio):** hoy el dueño lo es de todos los negocios.
  Si se quiere un dueño distinto por negocio, es una decisión de producto
  que cambia permisos en toda la app.
- **AUD-65 (registro):** verificado en el panel el 2026-12-02 — el registro
  de cuentas nuevas está desactivado (nadie puede crear una cuenta solo).
- **AUD-68 (venta rápida):** CERRADO el 2026-12-03 (ronda 4): precio mínimo de $5 en ventas rápidas, en la app y en el servidor (migración 0018).
- **AUD-71 (PIN):** un atacante podría bloquear el PIN de alguien a
  propósito fallando muchas veces. El bloqueo es temporal y el dueño puede
  desbloquearlo; no hay forma de evitarlo sin quitar el bloqueo por
  intentos, que es lo que protege contra adivinar el PIN.
- **AUD-76 (aprobación de diferencias de caja):** decidido por César el 2026-12-03 — sin aprobación del dueño, solo el aviso. El aviso ya existe: al cerrar caja con diferencia mayor a $500 la confirmación sale en rojo advirtiendo.

## Segunda auditoría (2026-12-02/03)

Puntuación: **86/100** (antes 67/100). De los 78 hallazgos reales de la
primera auditoría (la cifra "66" del primer informe era un error de suma:
24 altos + 42 medios + 12 bajos = 78): **47 corregidos, 24 parciales,
7 pendientes**. Módulos funcionales: 13 de 22 (antes 5 de 22). Funcionalidad
real estimada: ~90% (antes ~75%).

Pendientes tras la segunda auditoría y la ronda 2 (2026-12-02): AUD-31
(offline, decisión), AUD-43 (prueba de respaldo), AUD-68 (precio mínimo,
decisión), AUD-75 (detalles menores) y AUD-04 (anular compra no revierte
costos). La ronda 2 cerró AUD-19, AUD-40, AUD-45, AUD-49, AUD-03, AUD-36 y
AUD-39. AUD-28 se cerró el 2026-12-03 con la regeneración automática de
schema.sql (commit c2bdde8). Quedan como parciales AUD-12 (timeouts solo en
las rutas críticas de dinero), AUD-16 (sin linter; pruebas solo de dinero y
carrito) y AUD-17 (caché sin deduplicación de peticiones concurrentes).
