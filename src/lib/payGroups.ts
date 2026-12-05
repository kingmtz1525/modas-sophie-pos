import type { PayMethod } from '../types'

/** Grupos principales de pago del modal de cobro. */
export type PayGroupKind = 'cash' | 'card' | 'transfer'
export const PAY_GROUP_LABELS: Record<PayGroupKind, string> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
}
const GROUP_ORDER: PayGroupKind[] = ['cash', 'transfer', 'card']

/** Grupos con al menos un método, en orden Efectivo, Transferencia, Tarjeta
 *  (el orden que pidió el dueño 2026-12-05). */
export function payGroups(methods: PayMethod[]): { kind: PayGroupKind; methods: PayMethod[] }[] {
  return GROUP_ORDER
    .map((kind) => ({ kind, methods: methods.filter((m) => m.kind === kind) }))
    .filter((g) => g.methods.length > 0)
}

/** Proveedores de tarjeta con comisión (Clip/Stori): métodos card con fee_percent configurado. */
export function cardProviders(methods: PayMethod[]): PayMethod[] {
  return methods.filter((m) => m.kind === 'card' && m.fee_percent !== null && m.fee_percent !== undefined)
}

/** Todos los métodos de tarjeta (Clip, Stori y la Tarjeta genérica), en el orden en que llegan. */
export function cardMethods(methods: PayMethod[]): PayMethod[] {
  return methods.filter((m) => m.kind === 'card')
}

export interface PrimarySelection {
  /** null = la primera fila usa un método sin grupo principal (kind 'other' o desconocido). */
  group: PayGroupKind | 'credit' | null
  /** Id del proveedor marcado en la sub-fila (Clip/Stori), o null. */
  providerId: string | null
}

/** Selección derivada de un solo método elegido (abonos, cambios, devoluciones). */
export function methodSelection(methodId: string, methods: PayMethod[]): PrimarySelection {
  if (!methodId) return { group: null, providerId: null }
  const m = methods.find((x) => x.id === methodId)
  if (!m) return { group: null, providerId: null }
  if (m.kind === 'cash') return { group: 'cash', providerId: null }
  if (m.kind === 'transfer') return { group: 'transfer', providerId: null }
  if (m.kind === 'card') {
    const isProvider = m.fee_percent !== null && m.fee_percent !== undefined
    return { group: 'card', providerId: isProvider ? m.id : null }
  }
  return { group: null, providerId: null }
}

/** Selección principal derivada de las filas de pago: sin filas = Crédito; si no, el kind de la primera fila. */
export function primarySelection(rows: { methodId: string }[], methods: PayMethod[]): PrimarySelection {
  if (rows.length === 0) return { group: 'credit', providerId: null }
  return methodSelection(rows[0].methodId, methods)
}
