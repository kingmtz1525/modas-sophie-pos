// Credencial del dispositivo para el acceso por PIN. El secreto es aleatorio (256 bits) y por sí solo no da acceso:
// el servidor exige además el PIN correcto. Se revoca desde la app (dueño o el propio empleado).
const KEY = 'msp.device'
export interface DeviceCred { deviceId: string; secret: string; name: string }

export function getDevice(): DeviceCred | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    if (v && typeof v.deviceId === 'string' && typeof v.secret === 'string' && typeof v.name === 'string') return v
  } catch { /* ignorar */ }
  return null
}
export const saveDevice = (d: DeviceCred) => localStorage.setItem(KEY, JSON.stringify(d))
export const clearDevice = () => localStorage.removeItem(KEY)
