# Migraciones de la base de datos

## Cómo aplicar una migración nueva

1. Entra a [Supabase](https://supabase.com) → proyecto **modas-sophie-pos** → **SQL Editor**.
2. Crea una consulta nueva, pega el archivo completo de `supabase/migrations/XXXX_*.sql` y pulsa **Run**.
3. Si dice **"Success. No rows returned"**, la migración quedó aplicada.
4. Aplica las migraciones **en orden** (0008, 0009, 0010, 0011, 0012…): cada una puede depender de la anterior.

Estado (diciembre 2026):

- `0006_delete_product_category.sql` — aplicada.
- `0007_display_name.sql` — aplicada.
- `0008_cancelled_sales.sql` — **pendiente de aplicar**.
- `0009_audit_and_rls.sql` — **pendiente de aplicar**.
- `0010_exchange_and_dates.sql` — **pendiente de aplicar**.
- `0011_void_purchase_expense.sql` — **pendiente de aplicar**.
- `0012_received_change_deletes_variant.sql` — **pendiente de aplicar**.

> Las funciones nuevas de la app (anular compra, editar/eliminar gasto,
> eliminar variante/cliente/proveedor, efectivo recibido y cambio, créditos
> liquidados) solo funcionan después de aplicar estas migraciones. Si la app
> muestra "Falta aplicar la actualización de la base de datos", es por esto.

## schema.sql (AUD-28)

`supabase/schema.sql` es una copia de la estructura que quedó desactualizada:
no contiene las migraciones 0006–0012. Para regenerarla hace falta la
contraseña de la base de datos (o `pg_dump` desde un equipo con acceso).
Hasta entonces, las migraciones numeradas son la fuente de verdad de los
cambios: no se edita `schema.sql` a mano.

## Pendientes que no se resuelven con código (auditoría 2026-12-02)

- **AUD-34 (MFA):** activar el segundo factor para la cuenta del dueño en el
  panel de Supabase → Authentication → MFA. Es configuración, no código.
- **AUD-43 (respaldo):** probar restaurar un respaldo en un proyecto de
  prueba de Supabase. No se puede probar en el proyecto real sin riesgo.
- **AUD-52 (dueño por negocio):** hoy el dueño lo es de todos los negocios.
  Si se quiere un dueño distinto por negocio, es una decisión de producto
  que cambia permisos en toda la app.
- **AUD-65 (registro):** verificar en el panel de Supabase →
  Authentication → Providers → Email que el registro de cuentas nuevas
  está desactivado (que nadie pueda crear una cuenta solo).
- **AUD-68 (venta rápida):** el cajero puede poner cualquier precio en una
  venta rápida, incluso $0.01. Es una decisión de negocio: si se quiere un
  precio mínimo, hay que decirlo y se agrega.
- **AUD-71 (PIN):** un atacante podría bloquear el PIN de alguien a
  propósito fallando muchas veces. El bloqueo es temporal y el dueño puede
  desbloquearlo; no hay forma de evitarlo sin quitar el bloqueo por
  intentos, que es lo que protege contra adivinar el PIN.
