import { round2 } from './money'

/** IVA general en México: 16% sobre la comisión del proveedor. */
export const FEE_IVA_RATE = 0.16

/** Configuración de comisión de un método de pago (columnas fee_* de
 *  `payment_methods`). Sin `fee_percent`, el método no tiene comisión. */
export interface FeeConfig {
  fee_percent?: number | null
  fee_fixed?: number | null
  fee_iva?: boolean | null
}

/** Comisión que cobra el proveedor (Clip/Stori) sobre un monto ya cobrado.
 *  Sin comisión configurada devuelve 0. El IVA se aplica sobre la comisión
 *  salvo que `fee_iva` sea false. */
export function methodFee(amount: number, method: FeeConfig): number {
  if (method.fee_percent === null || method.fee_percent === undefined) return 0
  const iva = method.fee_iva === false ? 1 : 1 + FEE_IVA_RATE
  return round2((amount * method.fee_percent / 100 + (method.fee_fixed ?? 0)) * iva)
}

/** Recargo exacto que debe pagar el cliente para que el dueño se quede con
 *  el total íntegro: `s` tal que `methodFee(base + s) === s` (la comisión
 *  se cobra sobre lo cobrado, recargo incluido). Sin comisión configurada,
 *  o si el denominador no es positivo, devuelve 0. */
export function grossUpSurcharge(base: number, method: FeeConfig): number {
  if (method.fee_percent === null || method.fee_percent === undefined) return 0
  const iva = method.fee_iva === false ? 1 : 1 + FEE_IVA_RATE
  const denom = 1 - (method.fee_percent / 100) * iva
  if (denom <= 0) return 0
  return round2(methodFee(base, method) / denom)
}
