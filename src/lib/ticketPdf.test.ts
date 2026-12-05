import { describe, expect, it } from 'vitest'
import { buildTicketPdf } from './ticketPdf'
import type { TicketPdfData } from './ticketPdf'

const sample: TicketPdfData = {
  businessName: 'MODAS SOPHIE',
  businessPhone: '771 755 39 67',
  branchName: 'Suc. Cuautepec',
  branchAddress: 'Calle Ejemplo 123',
  ticketNo: 124,
  dateTime: '03/12/2026, 10:15',
  cashier: 'Cesar',
  customerName: 'Ana',
  items: [
    { description: 'Blusa estampada M Rosa', quantity: 2, unitPrice: 180, discount: 30, lineTotal: 330 },
    { description: 'Pantalón mezclilla 32 Azul', quantity: 1, unitPrice: 320, discount: 0, lineTotal: 320 },
  ],
  subtotal: 680,
  discount: 30,
  total: 650,
  pays: [{ method: 'Efectivo', amount: 700 }],
  received: 700,
  change: 50,
  credit: 0,
}

describe('buildTicketPdf', () => {
  it('genera un PDF válido con el contenido del ticket', async () => {
    const blob = await buildTicketPdf(sample)
    expect(blob.type).toBe('application/pdf')
    expect(blob.size).toBeGreaterThan(500)
    const head = new TextDecoder().decode((await blob.arrayBuffer()).slice(0, 8))
    expect(head.startsWith('%PDF-')).toBe(true)
  })

  it('no falla sin cliente, sin dirección, sin teléfono ni pagos en efectivo', async () => {
    const blob = await buildTicketPdf({
      ...sample,
      customerName: null,
      branchAddress: null,
      businessPhone: null,
      items: [],
      pays: [],
      received: null,
      change: null,
    })
    expect(blob.size).toBeGreaterThan(500)
  })

  it('genera un PDF con el logo y el color del negocio, y no falla con un color inválido', async () => {
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const branded = await buildTicketPdf({ ...sample, accent: '#0369a1', logo: tinyPng })
    expect(branded.type).toBe('application/pdf')
    expect(branded.size).toBeGreaterThan(500)
    const badAccent = await buildTicketPdf({ ...sample, accent: 'no-es-un-color', logo: null })
    expect(badAccent.size).toBeGreaterThan(500)
  })

  it('genera un PDF válido con el recargo por pago con tarjeta', async () => {
    const blob = await buildTicketPdf({ ...sample, surcharge: 10.18, total: 660.18, pays: [{ method: 'Clip', amount: 660.18 }] })
    expect(blob.type).toBe('application/pdf')
    expect(blob.size).toBeGreaterThan(500)
  })
})
