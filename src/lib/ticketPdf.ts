import { money } from './money'

export interface TicketPdfItem {
  description: string
  quantity: number
  unitPrice: number
  discount: number
  lineTotal: number
}

export interface TicketPdfData {
  businessName: string
  businessPhone?: string | null
  branchName: string
  branchAddress: string | null
  ticketNo: number
  dateTime: string
  cashier: string
  customerName: string | null
  items: TicketPdfItem[]
  subtotal: number
  discount: number
  total: number
  pays: { method: string; amount: number }[]
  received: number | null
  change: number | null
  credit: number
  /** Recargo por pago con tarjeta que pagó el cliente (0 si no hubo). */
  surcharge?: number
  /** Color del negocio (hex, p. ej. #be185d): tiñe el nombre, las líneas y el total. */
  accent?: string | null
  /** Logo del negocio (data URI PNG): se dibuja arriba; si no hay, sale el nombre en texto. */
  logo?: string | null
}

// Ticket de 80 mm de ancho (226.77 pt). jsPDF se importa de forma dinámica
// para no engordar el paquete principal: solo se carga al enviar por SMS.
const PAGE_W = 226.77
const MARGIN = 10
const FONT = 10
/** Alto del recuadro rosa del TOTAL: con más aire que antes (22.5 pt) para
 *  que el total respire. La misma constante se usa al medir y al dibujar,
 *  para que la altura del PDF siga exacta. */
const TOTAL_BOX_H = 32
/** Tamaños del renglón TOTAL: la etiqueta en 11 pt y el monto un poco más
 *  grande (13 pt), en la misma línea base. */
const TOTAL_LABEL_SIZE = 11
const TOTAL_AMOUNT_SIZE = 13
/** Altura de las mayúsculas de Helvética (718/1000 em): centra la línea
 *  base para que el texto quede centrado de verdad en el recuadro. */
const CAP_HEIGHT = 0.718

type Op =
  | { t: 'text'; text: string; bold?: boolean; center?: boolean; size?: number; color?: 'accent' }
  | { t: 'row'; left: string; right: string; bold?: boolean; color?: 'accent'; box?: boolean }
  | { t: 'sep' }
  | { t: 'gap'; h: number }
  | { t: 'image'; data: string; w: number; h: number }
  | { t: 'policy'; header: string; lead: string; lines: string[] }

/** Genera el PDF del ticket (mismo contenido que el ticket impreso) y lo
 *  devuelve como Blob listo para subir al almacenamiento. */

/** Título del recuadro de la política: va en negrita y con el color del
 *  negocio para que el cliente no pase por alto las condiciones. */
export const POLICY_HEADER = 'POLÍTICA DE CAMBIOS'

/** Primera línea de la política (en negrita y sola en su renglón): el plazo.
 *  Es corta a propósito para que quepa en un solo renglón a 80 mm. */
export const POLICY_LEAD = 'Tienes 7 días para cambiarlo.'

/** Condiciones de cambio, una por renglón: el ticket y las tres reglas de
 *  precio (texto de César 2026-12-04, con las palabras ajustadas para que
 *  se lea formal: mismo precio sin cargo; mayor valor paga solo la
 *  diferencia; menor valor sin reembolso en efectivo). */
export const EXCHANGE_POLICY = [
  'Trae tu ticket físico o digital.',
  'Mismo precio: sin cargo.',
  'Mayor valor: pagas solo la diferencia.',
  'Menor valor: no hay reembolso en efectivo.',
]

const hexToRgb = (hex: string | null | undefined): [number, number, number] | null => {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex ?? '').trim())
  if (!m) return null
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) as [number, number, number]
}

/** Mezcla un color con blanco: f = 0 es el color puro, f = 1 es blanco. */
const tint = (rgb: [number, number, number], f: number): [number, number, number] =>
  rgb.map((v) => Math.round(v + (255 - v) * f)) as [number, number, number]

/** Dimensiones de un PNG desde su data URI (cabecera IHDR); si no se puede
 *  leer, se usa la proporción de los logos actuales (1000×321). */
const pngSize = (dataUri: string): { w: number; h: number } => {
  try {
    const b64 = dataUri.split(',')[1] ?? ''
    const bytes = Uint8Array.from(atob(b64.slice(0, 32)), (c) => c.charCodeAt(0))
    const view = new DataView(bytes.buffer)
    const w = view.getUint32(16)
    const h = view.getUint32(20)
    if (w > 0 && h > 0) return { w, h }
  } catch { /* sin dimensiones: proporción por defecto */ }
  return { w: 1000, h: 321 }
}

export async function buildTicketPdf(d: TicketPdfData): Promise<Blob> {
  const { jsPDF } = await import('jspdf')
  const accent = hexToRgb(d.accent)
  const accentTint = accent ? tint(accent, 0.88) : null

  const ops: Op[] = []
  // Logo arriba (el logo ya lleva el nombre del negocio); si no hay logo o
  // no se puede leer, el nombre sale en texto con el color del negocio.
  const logoSize = d.logo ? pngSize(d.logo) : null
  if (d.logo && logoSize) {
    const w = 96
    ops.push({ t: 'image', data: d.logo, w, h: (w * logoSize.h) / logoSize.w })
    ops.push({ t: 'gap', h: 6 })
  } else {
    ops.push({ t: 'text', text: d.businessName, bold: true, center: true, size: 13, color: 'accent' })
  }
  ops.push({ t: 'text', text: d.branchName, center: true, bold: true, size: 11 })
  if (d.branchAddress) ops.push({ t: 'text', text: d.branchAddress, center: true })
  if (d.businessPhone) ops.push({ t: 'text', text: `Tel. ${d.businessPhone}`, center: true })
  ops.push(
    { t: 'sep' },
    { t: 'row', left: `Ticket #${d.ticketNo}`, right: d.dateTime, bold: true },
  )
  if (d.cashier) ops.push({ t: 'row', left: 'Atendió', right: d.cashier })
  if (d.customerName) ops.push({ t: 'row', left: 'Cliente', right: d.customerName })
  ops.push({ t: 'sep' })
  for (const l of d.items) {
    ops.push({ t: 'text', text: l.description, bold: true })
    ops.push({
      t: 'row',
      left: `${l.quantity} x ${money(l.unitPrice)}${l.discount > 0 ? ` (-${money(l.discount)})` : ''}`,
      right: money(l.lineTotal),
    })
    ops.push({ t: 'gap', h: 6 })
  }
  ops.push(
    { t: 'sep' },
    { t: 'row', left: 'Subtotal', right: money(d.subtotal) },
  )
  if (d.discount > 0) ops.push({ t: 'row', left: 'Descuento', right: `-${money(d.discount)}` })
  if ((d.surcharge ?? 0) > 0) ops.push({ t: 'row', left: 'Comisión por pago con tarjeta', right: money(d.surcharge) })
  ops.push({ t: 'row', left: 'TOTAL', right: money(d.total), bold: true, color: 'accent', box: true })
  for (const p of d.pays) ops.push({ t: 'row', left: `Pago ${p.method}`, right: money(p.amount) })
  if (d.received !== null) ops.push({ t: 'row', left: 'Efectivo recibido', right: money(d.received) })
  if (d.change !== null && d.change > 0) ops.push({ t: 'row', left: 'Cambio', right: money(d.change) })
  if (d.credit > 0) ops.push({ t: 'row', left: 'A CRÉDITO (saldo)', right: money(d.credit), bold: true, color: 'accent' })
  ops.push({ t: 'sep' }, { t: 'text', text: '¡Gracias por su compra!', center: true, bold: true, color: 'accent' })
  // Pequeño hueco antes del recuadro: su borde superior no debe tocar el
  // renglón de agradecimiento (el rectángulo arranca en la línea base).
  ops.push({ t: 'gap', h: 6 })
  ops.push({ t: 'policy', header: POLICY_HEADER, lead: POLICY_LEAD, lines: EXCHANGE_POLICY })

  // Medir la altura con un documento provisional y crear el real con la
  // altura exacta, para que el PDF no salga con una página larga y vacía.
  const measure = new jsPDF({ unit: 'pt', format: [PAGE_W, 1200], orientation: 'portrait' })
  const usable = PAGE_W - MARGIN * 2
  // Interlineado con más aire que antes (1.45): el ticket se veía
  // amontonado, sobre todo al abrir el PDF en el teléfono.
  const lineH = (size: number) => size * 1.45
  /** Alto del recuadro de la política: rellenos, título, plazo en negrita y
   *  cada condición en su renglón con aire entre renglones. La misma
   *  fórmula se usa al medir y al dibujar, para que el rectángulo no
   *  corte ni sobre texto. */
  const policyBoxHeight = (pdf: { splitTextToSize: (t: string, w: number) => string[] }, lead: string, lines: string[]) => {
    let h = 9 + lineH(11) + 5
    h += (pdf.splitTextToSize(lead, usable) as string[]).length * lineH(11)
    h += 5
    for (const line of lines) {
      h += (pdf.splitTextToSize(line, usable) as string[]).length * lineH(FONT)
      h += 4
    }
    return h + 9 - 4
  }
  let height = 12
  for (const op of ops) {
    if (op.t === 'gap') { height += op.h; continue }
    if (op.t === 'sep') { height += 11; continue }
    if (op.t === 'image') { height += op.h; continue }
    if (op.t === 'policy') { height += policyBoxHeight(measure, op.lead, op.lines); continue }
    if (op.t === 'row') { height += op.box ? TOTAL_BOX_H : lineH(FONT); continue }
    measure.setFont('helvetica', op.bold ? 'bold' : 'normal')
    measure.setFontSize(op.size ?? FONT)
    height += (measure.splitTextToSize(op.text, usable) as string[]).length * lineH(op.size ?? FONT)
  }
  height += 12

  const doc = new jsPDF({ unit: 'pt', format: [PAGE_W, height], orientation: 'portrait', compress: true })
  doc.setProperties({ title: `Ticket #${d.ticketNo} - ${d.businessName}` })
  const setColor = (c: 'accent' | undefined) => {
    if (c === 'accent' && accent) doc.setTextColor(accent[0], accent[1], accent[2])
    else doc.setTextColor(0, 0, 0)
  }
  let y = 12
  for (const op of ops) {
    if (op.t === 'gap') { y += op.h; continue }
    if (op.t === 'policy') {
      // Recuadro de la política: fondo clarito y borde con el color del
      // negocio, título en negrita, el plazo en negrita en su propio
      // renglón y cada condición separada de la siguiente.
      const bh = policyBoxHeight(doc, op.lead, op.lines)
      if (accentTint) doc.setFillColor(accentTint[0], accentTint[1], accentTint[2])
      if (accent) doc.setDrawColor(accent[0], accent[1], accent[2])
      else doc.setDrawColor(120)
      doc.rect(MARGIN, y, usable, bh, accentTint ? 'FD' : 'D')
      y += 9
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(11)
      setColor('accent')
      y += lineH(11)
      doc.text(op.header, PAGE_W / 2, y, { align: 'center' })
      y += 5
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(11)
      setColor(undefined)
      const leadParts = doc.splitTextToSize(op.lead, usable) as string[]
      for (const part of leadParts) {
        y += lineH(11)
        doc.text(part, PAGE_W / 2, y, { align: 'center' })
      }
      y += 5
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(FONT)
      for (const [i, line] of op.lines.entries()) {
        const parts = doc.splitTextToSize(line, usable) as string[]
        for (const part of parts) {
          y += lineH(FONT)
          doc.text(part, PAGE_W / 2, y, { align: 'center' })
        }
        if (i < op.lines.length - 1) y += 4
      }
      y += 9
      continue
    }
    if (op.t === 'image') {
      doc.addImage(op.data, 'PNG', (PAGE_W - op.w) / 2, y, op.w, op.h)
      y += op.h
      continue
    }
    if (op.t === 'sep') {
      if (accent) doc.setDrawColor(accent[0], accent[1], accent[2])
      else doc.setDrawColor(120)
      doc.line(MARGIN, y + 4, PAGE_W - MARGIN, y + 4)
      y += 11
      continue
    }
    if (op.t === 'row') {
      if (op.box && accentTint) {
        // Recuadro del TOTAL: fondo clarito con el tinte del negocio y
        // borde fino con el color de acento, como el recuadro de la
        // política, con las esquinas redondeadas. La línea base se centra
        // por altura de mayúsculas: antes iba en y + 12 fijo y el texto
        // quedaba cargado hacia arriba (4 pt arriba, 10.5 pt abajo).
        doc.setFillColor(accentTint[0], accentTint[1], accentTint[2])
        if (accent) doc.setDrawColor(accent[0], accent[1], accent[2])
        else doc.setDrawColor(120)
        doc.roundedRect(MARGIN, y, usable, TOTAL_BOX_H, 4, 4, 'FD')
        const base = y + TOTAL_BOX_H / 2 + (TOTAL_AMOUNT_SIZE * CAP_HEIGHT) / 2
        doc.setFont('helvetica', 'bold')
        setColor(op.color)
        doc.setFontSize(TOTAL_LABEL_SIZE)
        doc.text(op.left, MARGIN + 6, base)
        doc.setFontSize(TOTAL_AMOUNT_SIZE)
        doc.text(op.right, PAGE_W - MARGIN - 6, base, { align: 'right' })
        y += TOTAL_BOX_H
        continue
      }
      doc.setFont('helvetica', op.bold ? 'bold' : 'normal')
      doc.setFontSize(op.bold ? 11 : FONT)
      setColor(op.color)
      doc.text(op.left, MARGIN, y + 8)
      doc.text(op.right, PAGE_W - MARGIN, y + 8, { align: 'right' })
      y += lineH(FONT)
      continue
    }
    doc.setFont('helvetica', op.bold ? 'bold' : 'normal')
    doc.setFontSize(op.size ?? FONT)
    setColor(op.color)
    const parts = doc.splitTextToSize(op.text, usable) as string[]
    // La línea base va a y + 8, igual que en las filas ('row'): antes se
    // avanzaba primero y se dibujaba en y, así que la descripción de un
    // artículo quedaba a solo 8 pt de su renglón de cantidad y los
    // caracteres se tocaban (el "encimado" que se veía en el teléfono).
    // El avance por renglón sigue siendo lineH, así que la medida total
    // no cambia.
    for (const part of parts) {
      if (op.center) doc.text(part, PAGE_W / 2, y + 8, { align: 'center' })
      else doc.text(part, MARGIN, y + 8)
      y += lineH(op.size ?? FONT)
    }
  }
  return doc.output('blob')
}
