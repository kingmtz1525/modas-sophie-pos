import { describe, expect, it, vi } from 'vitest'

// smsTicket importa el cliente de Supabase, que exige variables de entorno;
// en pruebas se sustituye por un doble mínimo (estas pruebas no suben nada).
vi.mock('./supabase', () => ({ supabase: { storage: { from: () => ({}) } }, SUPABASE_URL: 'https://ejemplo.supabase.co', SUPABASE_KEY: 'test' }))

import { normalizePhone, smsTicketText, smsTicketTextFull, smsUrl } from './smsTicket'
import type { TicketPdfData } from './ticketPdf'

const sample: TicketPdfData = {
  businessName: 'MODAS SOPHIE',
  branchName: 'Suc. Cuautepec',
  branchAddress: 'Calle Ejemplo 123',
  ticketNo: 124,
  dateTime: '03/12/2026, 10:15',
  cashier: 'Cesar',
  customerName: 'Ana',
  items: [{ description: 'Blusa estampada M Rosa', quantity: 2, unitPrice: 180, discount: 0, lineTotal: 360 }],
  subtotal: 360,
  discount: 0,
  total: 360,
  pays: [{ method: 'Efectivo', amount: 400 }],
  received: 400,
  change: 40,
  credit: 0,
}

describe('normalizePhone', () => {
  it('10 dígitos → +52', () => {
    expect(normalizePhone('7711234567')).toBe('+527711234567')
    expect(normalizePhone('771 123 45 67')).toBe('+527711234567')
  })
  it('acepta prefijo 52 y 521', () => {
    expect(normalizePhone('527711234567')).toBe('+527711234567')
    expect(normalizePhone('5217711234567')).toBe('+527711234567')
    expect(normalizePhone('+52 771 123 4567')).toBe('+527711234567')
  })
  it('rechaza números cortos o vacíos', () => {
    expect(normalizePhone('')).toBeNull()
    expect(normalizePhone('123')).toBeNull()
    expect(normalizePhone('7711234')).toBeNull()
  })
})

describe('smsTicketText', () => {
  it('lleva negocio, gracias, total y link del PDF', () => {
    const t = smsTicketText('MODAS SOPHIE', 124, 650, 'https://ejemplo.com/ticket-124.pdf')
    expect(t).toContain('MODAS SOPHIE')
    expect(t).toContain('Total: $650.00')
    expect(t).toContain('Tu ticket #124:')
    expect(t).toContain('https://ejemplo.com/ticket-124.pdf')
    expect(t).not.toContain('Blusa')
  })
})

describe('smsTicketTextFull', () => {
  it('incluye las prendas y el total cuando no hay PDF', () => {
    const t = smsTicketTextFull(sample)
    expect(t).toContain('2x Blusa estampada M Rosa $360.00')
    expect(t).toContain('TOTAL: $360.00')
    expect(t).toContain('Cambio: $40.00')
  })
  it('muestra la comisión por pago con tarjeta antes del TOTAL', () => {
    const t = smsTicketTextFull({ ...sample, surcharge: 10.18, total: 370.18, pays: [{ method: 'Clip', amount: 370.18 }] })
    expect(t).toContain('Comisión por pago con tarjeta: $10.18')
    expect(t.indexOf('Comisión por pago con tarjeta')).toBeLessThan(t.indexOf('TOTAL: $370.18'))
  })
})

describe('smsUrl', () => {
  it('abre sms: con el texto codificado', () => {
    const u = smsUrl('+527711234567', 'Hola\nTotal: $10.00')
    expect(u.startsWith('sms:+527711234567?body=')).toBe(true)
    expect(decodeURIComponent(u.split('body=')[1])).toBe('Hola\nTotal: $10.00')
  })
})
