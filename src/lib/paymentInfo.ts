/**
 * Lógica pura de pagos y confianza (fase 4): datos de pago que César
 * captura para recibir anticipos (se muestran PÚBLICOS en la tienda si
 * los captura), su validación y cómo se escriben en mensajes. Sin React
 * ni red, para poder probarla sola. Espeja la migración 0034.
 */

export interface PaymentInfo {
  bank_name: string
  account_holder: string
  /** 18 dígitos o vacío. */
  clabe: string
  /** 16 dígitos o vacío. */
  card_number: string
  /** Link https de pago o vacío. */
  payment_link: string
  instructions: string
}

export const emptyPaymentInfo = (): PaymentInfo => ({
  bank_name: '', account_holder: '', clabe: '', card_number: '',
  payment_link: '', instructions: '',
})

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/** Valida y normaliza lo que devuelve get_public_catalog / la tabla. */
export function parsePaymentInfo(raw: unknown): PaymentInfo {
  if (!raw || typeof raw !== 'object') return emptyPaymentInfo()
  const r = raw as Record<string, unknown>
  return {
    bank_name: text(r.bank_name),
    account_holder: text(r.account_holder),
    clabe: text(r.clabe).replace(/[^0-9]/g, ''),
    card_number: text(r.card_number).replace(/[^0-9]/g, ''),
    payment_link: text(r.payment_link),
    instructions: text(r.instructions),
  }
}

/** ¿Hay datos útiles para que el cliente mande su anticipo sin preguntar? */
export const hasPublicPaymentInfo = (info: PaymentInfo | null | undefined) =>
  !!info && (info.clabe !== '' || info.card_number !== '' || info.payment_link !== '')

/** CLABE válida: vacía (no se captura) o 18 dígitos. */
export const isValidClabe = (raw: string) => {
  const digits = (raw ?? '').replace(/[^0-9]/g, '')
  return digits === '' || /^[0-9]{18}$/.test(digits)
}

/** Tarjeta válida: vacía o 16 dígitos. */
export const isValidCardNumber = (raw: string) => {
  const digits = (raw ?? '').replace(/[^0-9]/g, '')
  return digits === '' || /^[0-9]{16}$/.test(digits)
}

/** Link de pago válido: vacío o https sin espacios. */
export const isValidPaymentLink = (raw: string) => {
  const link = (raw ?? '').trim()
  return link === '' || /^https:\/\/\S+$/.test(link)
}

/** Primer error del formulario de datos de pago, o null si está bien. */
export function paymentInfoError(info: PaymentInfo): string | null {
  if (!isValidClabe(info.clabe)) return 'La CLABE debe tener 18 dígitos (o déjala vacía).'
  if (!isValidCardNumber(info.card_number)) {
    return 'El número de tarjeta debe tener 16 dígitos (o déjalo vacío).'
  }
  if (!isValidPaymentLink(info.payment_link)) {
    return 'El link de pago debe empezar con https:// (o déjalo vacío).'
  }
  return null
}

/** Agrupa dígitos de 4 en 4 para leerlos/copiarlos sin equivocarse. */
export const groupDigits = (digits: string) =>
  digits.replace(/[^0-9]/g, '').replace(/(\d{4})(?=\d)/g, '$1 ')

/**
 * Renglones de datos de pago para mensajes de WhatsApp (solo campos
 * capturados). Vacío si no hay datos útiles.
 */
export function paymentInfoLines(info: PaymentInfo | null | undefined): string[] {
  if (!hasPublicPaymentInfo(info)) return []
  const p = info as PaymentInfo
  const lines: string[] = []
  if (p.bank_name) lines.push(`Banco: ${p.bank_name}`)
  if (p.account_holder) lines.push(`Titular: ${p.account_holder}`)
  if (p.clabe) lines.push(`CLABE: ${groupDigits(p.clabe)}`)
  if (p.card_number) lines.push(`Tarjeta: ${groupDigits(p.card_number)}`)
  if (p.payment_link) lines.push(`Link de pago: ${p.payment_link}`)
  if (p.instructions) lines.push(p.instructions)
  return lines
}
