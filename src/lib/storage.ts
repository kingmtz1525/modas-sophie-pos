// Todo dato temporal de un usuario (carritos, formularios) vive bajo "msp.u.<usuario>." para poder limpiarlo.
// Carritos por sucursal: "msp.u.<usuario>.b.<sucursal>.<nombre>".
const PREFIX = 'msp.u.'

export const userKey = (uid: string, key: string) => `${PREFIX}${uid}.${key}`
export const branchKey = (uid: string, branchId: string, key: string) => `${PREFIX}${uid}.b.${branchId}.${key}`

function removeByPrefix(prefix: string) {
  for (const store of [localStorage, sessionStorage]) {
    for (const k of Object.keys(store)) if (k.startsWith(prefix)) store.removeItem(k)
  }
}
/** Cierre de sesión / cambio de empleado: borra todo lo temporal de todos los usuarios de este equipo. */
export const clearUserData = () => removeByPrefix(PREFIX)
/** Cambio de sucursal: borra lo temporal de la sucursal anterior. */
export const clearBranchData = (uid: string, branchId: string) => removeByPrefix(`${PREFIX}${uid}.b.${branchId}.`)

export function readJson<T>(key: string): T | null {
  try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : null } catch { return null }
}
export function writeJson(key: string, value: unknown): boolean {
  try { localStorage.setItem(key, JSON.stringify(value)); return true } catch { return false /* almacenamiento lleno o bloqueado */ }
}
