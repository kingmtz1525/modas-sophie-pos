# MODAS SOPHIE POS

Aplicación privada (PWA) para administrar MODAS SOPHIE y SOPHIE PHONE: ventas, inventarios, cajas, créditos y reportes.
React + TypeScript + Vite · Supabase (Auth, PostgreSQL con RLS, Edge Functions) · Cloudflare Pages.

## Estado
En uso (diciembre 2026): inicio de sesión con correo/contraseña o Google, acceso rápido por PIN en teléfonos vinculados,
bloqueo automático, selector de negocio/sucursal por permisos y administración de empleados (dueño).
Punto de venta con varios carritos, venta sin internet con sincronización automática, cobro en efectivo, transferencia y
tarjeta (Clip/Stori, con recargo opcional), ticket impreso, por Bluetooth o por SMS, caja (apertura, movimientos, corte y
cierre), historial de ventas, catálogo e inventario con variantes (talla/color, SKU opcional), clientes y créditos con
abonos, compras, gastos, devoluciones y cambios de prendas, cartulinas de precios, reportes del dueño y auditoría.
PWA instalable; también hay APK (Capacitor) que carga el sitio en vivo.

## Desarrollo local
```
npm install
cp .env.example .env     # completa con los valores públicos de tu proyecto de Supabase
npm run dev
npm run build            # comprueba tipos y genera dist/
```
`.env` nunca se sube a GitHub. Solo lleva la URL y la clave pública (publishable/anon). Jamás pongas `service_role` en el frontend.

## Despliegue en Cloudflare Pages (plan gratuito)
1. Cloudflare → Workers & Pages → Create → Pages → Connect to Git → elige este repositorio.
2. Framework preset: Vite · Build command: `npm run build` · Output directory: `dist`.
3. Variables de entorno (Production): `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` (valores públicos del proyecto).

## Acceso por PIN (cómo funciona)
- El PIN **no** reemplaza la autenticación: solo funciona en un teléfono **vinculado**.
- Vincular: el empleado entra con contraseña y en *Mi cuenta* activa el PIN. El servidor crea un secreto de dispositivo (256 bits);
  en la base solo se guarda su hash. El PIN se guarda con bcrypt.
- Entrar con PIN: la Edge Function `pin-login` exige id+secreto del dispositivo y el PIN, los verifica en PostgreSQL y emite un
  token de un solo uso que el cliente canjea por una sesión normal de Supabase.
- Límites: 5 fallos → bloqueo de 15 min; al 10.º fallo el PIN se desactiva hasta entrar con contraseña o que el dueño lo restablezca.
- El dueño no usa PIN para entrar. Nadie puede leer PIN ni secretos.

## Migraciones y respaldo
- Las migraciones 0001–0005 están en `supabase/migrations_history.sql`; de la 0006 en adelante, en `supabase/migrations/`
  (ver `supabase/MIGRACIONES.md`).
- El plan gratuito de Supabase no incluye respaldos automáticos: se hace un respaldo mensual manual de la base.
