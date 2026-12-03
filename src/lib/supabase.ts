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
export const supabase = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'msp.auth' },
  global: { fetch: fetchWithTimeout },
})
