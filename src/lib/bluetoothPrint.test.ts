import { describe, expect, it } from 'vitest'
import { buildTicketEscPos, buildTicketLines, chunkBytes, encodeCp850 } from './bluetoothPrint'
import type { TicketPdfData } from './ticketPdf'

const sample: TicketPdfData = {
  businessName: 'MODAS SOPHIE',
  businessPhone: '771 755 39 67',
  branchName: 'Matriz',
  branchAddress: 'Calle Hidalgo 123',
  ticketNo: 42,
  dateTime: '03/12/2026, 12:30 p.m.',
  cashier: 'César',
  customerName: 'Ana María',
  items: [
    { description: 'Blusa floreada talla M color rojo', quantity: 2, unitPrice: 150, discount: 0, lineTotal: 300 },
    { description: 'Pantalón', quantity: 1, unitPrice: 299.5, discount: 20, lineTotal: 279.5 },
  ],
  subtotal: 599.5,
  discount: 20,
  total: 579.5,
  pays: [{ method: 'Efectivo', amount: 579.5 }],
  received: 600,
  change: 20.5,
  credit: 0,
}

describe('encodeCp850', () => {
  it('deja el ASCII tal cual', () => {
    expect(Array.from(encodeCp850('ABC 123 $'))).toEqual([65, 66, 67, 32, 49, 50, 51, 32, 36])
  })
  it('codifica los acentos en español', () => {
    expect(Array.from(encodeCp850('César'))).toEqual([0x43, 0x82, 0x73, 0x61, 0x72])
    expect(Array.from(encodeCp850('Ñoño'))).toEqual([0xa5, 0x6f, 0xa4, 0x6f])
    expect(Array.from(encodeCp850('¡Gracias!'))).toEqual([0xad, 0x47, 0x72, 0x61, 0x63, 0x69, 0x61, 0x73, 0x21])
  })
  it('aproxima lo que no está en CP850', () => {
    expect(Array.from(encodeCp850('€10'))).toEqual([0x45, 0x55, 0x52, 0x31, 0x30])
    expect(encodeCp850('→')[0]).toBe(0x3f)
  })
})

describe('buildTicketLines', () => {
  it('en 58 mm ninguna línea pasa de 32 caracteres', () => {
    for (const op of buildTicketLines(sample, '58')) {
      if ('left' in op) {
        expect(op.left.length + 1 + op.right.length).toBeLessThanOrEqual(32)
      } else {
        expect(op.text.length).toBeLessThanOrEqual(32)
      }
    }
  })
  it('en 80 mm ninguna línea pasa de 48 caracteres', () => {
    for (const op of buildTicketLines(sample, '80')) {
      if ('left' in op) {
        expect(op.left.length + 1 + op.right.length).toBeLessThanOrEqual(48)
      } else {
        expect(op.text.length).toBeLessThanOrEqual(48)
      }
    }
  })
  it('incluye el negocio, el teléfono, el total, el cambio y la política de cambios', () => {
    const lines = buildTicketLines(sample, '58')
    const texts = lines.map((op) => ('left' in op ? `${op.left}${op.right}` : op.text))
    expect(texts.some((t) => t.includes('MODAS SOPHIE'))).toBe(true)
    expect(texts.some((t) => t.includes('Tel. 771 755 39 67'))).toBe(true)
    expect(texts.some((t) => t.includes('TOTAL') && t.includes('$579.50'))).toBe(true)
    expect(texts.some((t) => t.includes('Cambio') && t.includes('$20.50'))).toBe(true)
    expect(texts.some((t) => t.includes('POLÍTICA DE CAMBIOS'))).toBe(true)
    expect(texts.some((t) => t.includes('7 días'))).toBe(true)
    expect(texts.some((t) => t.includes('reembolso'))).toBe(true)
  })
  it('muestra la comisión por pago con tarjeta antes del TOTAL, sin pasar el ancho', () => {
    for (const width of ['58', '80'] as const) {
      const cols = width === '58' ? 32 : 48
      const lines = buildTicketLines({ ...sample, surcharge: 10.18, total: 589.68 }, width)
      const texts = lines.map((op) => ('left' in op ? `${op.left}${op.right}` : op.text))
      expect(texts.some((t) => t.includes('Comisión por pago con tarjeta'))).toBe(true)
      expect(texts.some((t) => t.includes('$10.18'))).toBe(true)
      const feeIdx = texts.findIndex((t) => t.includes('Comisión por pago con tarjeta'))
      const totalIdx = texts.findIndex((t) => t.includes('TOTAL'))
      expect(feeIdx).toBeGreaterThan(-1)
      expect(feeIdx).toBeLessThan(totalIdx)
      for (const op of lines) {
        if ('left' in op) expect(op.left.length + 1 + op.right.length).toBeLessThanOrEqual(cols)
        else expect(op.text.length).toBeLessThanOrEqual(cols)
      }
    }
  })
})

describe('buildTicketEscPos', () => {
  it('empieza con ESC @ y la página CP850, y termina con el corte', () => {
    const bytes = buildTicketEscPos(sample, '58')
    expect(Array.from(bytes.slice(0, 2))).toEqual([0x1b, 0x40])
    expect(Array.from(bytes.slice(2, 5))).toEqual([0x1b, 0x74, 0x02])
    expect(Array.from(bytes.slice(-4))).toEqual([0x1d, 0x56, 0x42, 0x00])
  })
  it('contiene el nombre del negocio y el total codificados', () => {
    const bytes = buildTicketEscPos(sample, '58')
    const text = Array.from(bytes)
    const has = (seq: number[]) => text.some((_, i) => seq.every((b, j) => text[i + j] === b))
    expect(has(Array.from(encodeCp850('MODAS SOPHIE')))).toBe(true)
    expect(has(Array.from(encodeCp850('TOTAL')))).toBe(true)
    expect(has(Array.from(encodeCp850('$579.50')))).toBe(true)
  })
})

describe('nota de entrega por Bluetooth', () => {
  it('no sale por defecto', () => {
    const texts = buildTicketLines(sample, '58').map((op) => ('left' in op ? `${op.left}${op.right}` : op.text))
    expect(texts.some((t) => t.includes('NOTA DE ENTREGA'))).toBe(false)
  })
  it('sale con el bloque de firma cuando se pide, sin pasar el ancho', () => {
    for (const width of ['58', '80'] as const) {
      const cols = width === '58' ? 32 : 48
      const lines = buildTicketLines(sample, width, true)
      const texts = lines.map((op) => ('left' in op ? `${op.left}${op.right}` : op.text))
      expect(texts.some((t) => t.includes('NOTA DE ENTREGA') && t.includes('Folio #42'))).toBe(true)
      expect(texts.some((t) => t.startsWith('Entregó: '))).toBe(true)
      expect(texts.some((t) => t.startsWith('Recibí conforme: '))).toBe(true)
      expect(texts.some((t) => t.startsWith('Nombre y firma: '))).toBe(true)
      expect(texts.some((t) => t.includes('Fecha: ___/___/___'))).toBe(true)
      for (const op of lines) {
        if ('left' in op) expect(op.left.length + 1 + op.right.length).toBeLessThanOrEqual(cols)
        else expect(op.text.length).toBeLessThanOrEqual(cols)
      }
    }
  })
  it('los bytes ESC/POS incluyen la nota cuando se pide', () => {
    const bytes = buildTicketEscPos(sample, '58', true)
    const text = Array.from(bytes)
    const seq = Array.from(encodeCp850('NOTA DE ENTREGA'))
    expect(text.some((_, i) => seq.every((b, j) => text[i + j] === b))).toBe(true)
  })
})

describe('chunkBytes', () => {
  it('parte en trozos del tamaño pedido', () => {
    const data = new Uint8Array(250).map((_, i) => i % 256)
    const chunks = chunkBytes(data, 100)
    expect(chunks.map((c) => c.length)).toEqual([100, 100, 50])
    expect(chunks[2][0]).toBe(200)
  })
  it('no parte si cabe en un trozo', () => {
    expect(chunkBytes(new Uint8Array(10), 100)).toHaveLength(1)
  })
})
