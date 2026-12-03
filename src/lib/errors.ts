const TECH = /violates|constraint|relation|column|function|syntax|JWT|schema|permission denied|policy/i

/** ¿El error es un fallo de red (el servidor no respondió)? En ese caso la
 *  operación pudo haberse registrado aunque no lo sepamos: nunca reintentarla
 *  a ciegas ni reconstruirla como si no hubiera pasado. */
export function isNetworkError(e: unknown): boolean {
  const m = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : ''
  return /Failed to fetch|NetworkError|Load failed|tardó demasiado/i.test(m)
}

/** Convierte errores técnicos en mensajes claros. Los mensajes propios del servidor (en español) se muestran tal cual. */
export function errText(e: unknown, fallback = 'No se pudo completar la operación. Intenta de nuevo.'): string {
  const m = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : ''
  if (!m) return fallback
  if (/Invalid login credentials/i.test(m)) return 'Correo o contraseña incorrectos'
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Sin conexión con el servidor. Revisa tu internet.'
  if (/row-level security|permission denied/i.test(m)) return 'No tienes permiso para esta operación'
  if (/duplicate key/i.test(m)) return 'Ya existe un registro igual'
  if (/Email not confirmed|banned/i.test(m)) return 'Esta cuenta no puede iniciar sesión'
  if (TECH.test(m) || m.length > 200) return fallback
  return m
}
