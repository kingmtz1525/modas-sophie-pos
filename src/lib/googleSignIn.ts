/** Inicio de sesión con Google (OAuth).
 *
 *  El proveedor de Google NO está activado todavía en Supabase: este código
 *  prepara el botón y el manejo del regreso, y la prueba real (entrar con
 *  Google) queda para cuando el proveedor esté activado con su Client ID y
 *  su Secret. El registro sigue cerrado, así que una cuenta de Google sin
 *  empleado creado es rechazada por Supabase con `signup_disabled`.
 *
 *  Al regresar de Google con un error, Supabase deja los parámetros en la
 *  URL (query y/o fragmento): `error=access_denied&error_code=signup_disabled`.
 *  No hay creación de cuentas en el cliente: solo se traduce el error a un
 *  mensaje claro. */

/** Mensaje cuando la cuenta de Google no tiene un empleado creado. */
export const GOOGLE_NOT_REGISTERED =
  'Esa cuenta de Google no está registrada como empleado. Pídele al dueño que te registre.'

/** Mensaje genérico para cualquier otro fallo al volver de Google. */
export const GOOGLE_GENERIC_ERROR = 'No se pudo entrar con Google. Intenta de nuevo.'

/** Lee el regreso de Google en la URL y devuelve el mensaje a mostrar, o
 *  `null` si no hubo error. `search` es `location.search` y `hash` es
 *  `location.hash` (con o sin `?` / `#` iniciales). */
export function parseOAuthReturn(search: string, hash = ''): string | null {
  const strip = (s: string) => (s.startsWith('?') || s.startsWith('#') ? s.slice(1) : s)
  const query = new URLSearchParams(strip(search))
  const fragment = new URLSearchParams(strip(hash))
  const error = query.get('error') ?? fragment.get('error')
  if (!error) return null
  const code = query.get('error_code') ?? fragment.get('error_code')
  if (code === 'signup_disabled') return GOOGLE_NOT_REGISTERED
  return GOOGLE_GENERIC_ERROR
}
