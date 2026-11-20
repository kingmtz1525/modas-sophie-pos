# Respaldos y recuperación

El plan gratuito de Supabase **no incluye respaldos automáticos**. Este proyecto los hace con una tarea de GitHub (`.github/workflows/respaldo.yml`).

## Qué hace cada noche (08:17 UTC)
1. Copia completa de la base (esquemas `public`, `private` y `auth`: datos, empleados y permisos).
2. La **cifra** con una frase secreta (AES-256) y la guarda 14 días como archivo de la ejecución (pestaña *Actions*). El archivo sin cifrar nunca se sube.
3. Guarda en el repositorio `supabase/schema.sql` (estructura, reglas de seguridad y funciones) y `supabase/migrations_history.sql` (historial de migraciones). No contienen datos del negocio.

## Puesta en marcha (una sola vez)
1. GitHub → repositorio → *Settings → Secrets and variables → Actions → New repository secret*:
   - `SUPABASE_DB_URL`: en Supabase, botón **Connect** → **Session pooler** → copia la URI y reemplaza `[YOUR-PASSWORD]` por la contraseña de la base de datos (si no la sabes: Project Settings → Database → Reset database password). Usa **Session pooler**: GitHub no puede usar la conexión directa (IPv6).
   - `BACKUP_PASSPHRASE`: una frase larga que inventes. **Guárdala en tu gestor de contraseñas y en papel: sin ella los respaldos no se pueden abrir.**
2. Pestaña *Actions* → *Respaldo nocturno de la base de datos* → *Run workflow* para probarlo. Debe terminar en verde.
3. Nunca compartas estos secretos con nadie, ni con Claude.

## Límites (plan gratuito de GitHub)
Las ejecuciones usan ~3 minutos al día de los ~2,000 incluidos al mes. Los archivos de respaldo comparten 500 MB de almacenamiento (por eso duran 14 días). No agregues tarjeta: si algo se acercara al límite, GitHub bloquea en lugar de cobrar. **Cada mes, descarga a mano el respaldo más reciente** (Actions → ejecución → *Artifacts*) y guárdalo fuera de GitHub (por ejemplo, en tu computadora).

## Recuperar la información
> Estos pasos **no se han probado todavía**. Haz una prueba de restauración en un proyecto de Supabase de prueba antes de necesitarlos.
1. Descarga el archivo `respaldo-AAAAMMDD-HHMM.dump.gpg` y descífralo: `gpg --output respaldo.dump --decrypt respaldo-AAAAMMDD-HHMM.dump.gpg`
2. Crea un proyecto nuevo de Supabase y aplica la estructura (`supabase/schema.sql`) o restaura con `pg_restore --no-owner --no-privileges -d "<URI Session pooler del proyecto nuevo>" respaldo.dump`. El esquema `auth` ya existe en un proyecto nuevo y puede requerir restaurar solo sus datos (`--data-only -n auth`).
3. Vuelve a desplegar las funciones de `supabase/functions` y revisa en Supabase que **los registros públicos sigan desactivados**.
4. Cambia las variables `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` en Cloudflare Pages por las del proyecto nuevo.

Si algo falla, abre una conversación con Claude, comparte este archivo y el mensaje de error (nunca las contraseñas).
