import { supabase } from './supabase'
import { money } from './money'
import { EXCHANGE_POLICY, POLICY_HEADER, POLICY_LEAD } from './ticketPdf'
import type { TicketPdfData } from './ticketPdf'

/** Normaliza un celular mexicano a formato internacional (+52…).
 *  Acepta 10 dígitos, con espacios o guiones, o con prefijo 52 / 521.
 *  Devuelve null si no tiene pinta de celular válido. */
export function normalizePhone(raw: string): string | null {
  const d = raw.replace(/\D/g, '')
  if (d.length === 10) return `+52${d}`
  if (d.length === 12 && d.startsWith('52')) return `+${d}`
  if (d.length === 13 && d.startsWith('521')) return `+52${d.slice(3)}`
  return null
}

/** Texto del SMS acordado: negocio, gracias, TOTAL y link del PDF.
 *  El cliente decide si abre el link para ver las descripciones. */
export function smsTicketText(businessName: string, ticketNo: number, total: number, pdfUrl: string): string {
  return `${businessName}\nGracias por su compra.\nTotal: ${money(total)}\nTu ticket #${ticketNo}:\n${pdfUrl}`
}

/** Texto de respaldo cuando no se pudo subir el PDF: el ticket completo en
 *  texto, para que el cliente lo reciba de todos modos. */
export function smsTicketTextFull(d: TicketPdfData): string {
  const lines = [
    d.businessName,
    `Ticket #${d.ticketNo} · ${d.dateTime}`,
    ...d.items.map((l) => `${l.quantity}x ${l.description} ${money(l.lineTotal)}`),
    `Subtotal: ${money(d.subtotal)}`,
  ]
  if (d.discount > 0) lines.push(`Descuento: -${money(d.discount)}`)
  if ((d.surcharge ?? 0) > 0) lines.push(`Comisión por pago con tarjeta: ${money(d.surcharge)}`)
  lines.push(`TOTAL: ${money(d.total)}`)
  for (const p of d.pays) lines.push(`Pago ${p.method}: ${money(p.amount)}`)
  if (d.received !== null) lines.push(`Efectivo recibido: ${money(d.received)}`)
  if (d.change !== null && d.change > 0) lines.push(`Cambio: ${money(d.change)}`)
  if (d.credit > 0) lines.push(`A crédito (saldo): ${money(d.credit)}`)
  lines.push('¡Gracias por su compra!')
  lines.push(POLICY_HEADER)
  lines.push(POLICY_LEAD)
  lines.push(...EXCHANGE_POLICY)
  return lines.join('\n')
}

/** Enlace sms: que abre la app de mensajes del teléfono con el texto listo.
 *  El envío usa el plan del teléfono (César tiene SMS ilimitados), sin costo extra. */
export function smsUrl(phone: string, text: string): string {
  return `sms:${phone}?body=${encodeURIComponent(text)}`
}

/** Sube el PDF del ticket al bucket público "tickets" y devuelve su link.
 *  El link lo abre cualquiera que lo tenga, sin iniciar sesión. */
export async function uploadTicketPdf(saleId: string, blob: Blob): Promise<string> {
  const path = `${saleId}.pdf`
  const { error } = await supabase.storage.from('tickets').upload(path, blob, {
    contentType: 'application/pdf',
    upsert: true,
  })
  if (error) throw error
  return supabase.storage.from('tickets').getPublicUrl(path).data.publicUrl
}
