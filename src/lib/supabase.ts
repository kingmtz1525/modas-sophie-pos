import { createClient } from '@supabase/supabase-js'
import { withTimeout } from './timeout'

export const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
export const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string
if (!SUPABASE_URL || !SUPABASE_KEY) {
  throw new Error('Falta configurar VITE_SUPABASE_URL y VITE_SUPABASE_ANON_KEY')
}

// AUD-12: ninguna petición a Supabase puede quedarse colgada para siempre.
// Antes solo los 4 caminos críticos de dinero y el PIN tenían límite de 30 s;
// ahora TODAS las llamadas (datos, autenticación, archivos y funciones) pasan
// por este fetch con el mismo límite. Si se acaba el tiempo, la pantalla avisa
// y el usuario puede reintentar; la operación de fondo puede seguir, por eso
// los reintentos usan claves de idempotencia y nunca duplican nada.
const fetchWithTimeout: typeof fetch = (input, init) =>
  withTimeout(fetch(input, init), 30000, 'La conexión con el servidor')

// Solo clave pública. Los permisos reales los aplican RLS y las funciones de la base de datos.
// detectSessionInUrl DEBE ser true: el regreso de Google (y el enlace de
// recuperar contraseña) trae la sesión en el fragmento de la URL
// (#access_token=...). Con false la app nunca la tomaba y el usuario se
// quedaba en la pantalla de inicio aunque Supabase ya lo había autenticado
// (pasó el 2026-12-10: Google vinculado bien y last_sign_in_at registrado,
// pero la app no entró).
// flowType 'pkce': el flujo nativo de Google en la APK (ver nativeOAuth.ts)
// regresa con `?code=` al deep link y lo intercambia con exchangeCodeForSession.
// En el navegador no cambia nada: auth-js intercambia el `?code=` al cargar,
// borra el parámetro de la URL y un intercambio fallido no invalida la
// sesión que ya existe.
export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce', storageKey: 'msp.auth' },
  global: { fetch: fetchWithTimeout },
})
