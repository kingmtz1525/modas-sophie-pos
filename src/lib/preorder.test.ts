import { describe, expect, it } from 'vitest'
import {
  NORMAL_PREORDER, canPreorder, parsePreorderInfo, parsePreorderSummary,
  preorderClosesLabel, preorderDateLabel, preorderFormError,
  preorderMissingLabel, preorderProgress, preorderProgressLabel,
  preorderRefundMessage, preorderState, toDatetimeLocalValue,
  type PreorderInfo,
} from './preorder'

const info = (over: Partial<PreorderInfo> = {}): PreorderInfo => ({
  sale_mode: 'preventa', goal: 10, reserved: 7,
  closes_at: '2026-12-20T18:00:00-06:00',
  goal_reached: false, closed: false, ...over,
})
const NOW = new Date('2026-12-18T12:00:00-06:00')

describe('parsePreorderInfo', () => {
  it('normal por defecto y con respuestas viejas sin campos', () => {
    expect(parsePreorderInfo({})).toEqual(NORMAL_PREORDER)
    expect(parsePreorderInfo({ sale_mode: 'normal' }).sale_mode).toBe('normal')
  })
  it('lee la preventa del catálogo', () => {
    const p = parsePreorderInfo({
      sale_mode: 'preventa', preorder_goal: 10, preorder_reserved: 12,
      preorder_closes_at: '2026-12-20T18:00:00-06:00',
      preorder_goal_reached: true, preorder_closed: false,
    })
    expect(p).toMatchObject({ goal: 10, reserved: 12, goal_reached: true, closed: false })
  })
})

describe('preorderState / canPreorder', () => {
  it('en curso antes del cierre sin meta', () => {
    expect(preorderState(info(), NOW)).toBe('en-curso')
    expect(canPreorder(info(), NOW)).toBe(true)
  })
  it('meta alcanzada sigue aceptando apartados hasta el cierre', () => {
    const p = info({ reserved: 10 })
    expect(preorderState(p, NOW)).toBe('meta-alcanzada')
    expect(canPreorder(p, NOW)).toBe(true)
  })
  it('cerrada por fecha ya no acepta, con o sin meta', () => {
    const after = new Date('2026-12-21T12:00:00-06:00')
    expect(preorderState(info(), after)).toBe('cerrada-sin-meta')
    expect(preorderState(info({ reserved: 15 }), after)).toBe('cerrada')
    expect(canPreorder(info({ reserved: 15 }), after)).toBe(false)
  })
  it('normal no es preventa', () => {
    expect(preorderState(NORMAL_PREORDER, NOW)).toBe('normal')
    expect(canPreorder(NORMAL_PREORDER, NOW)).toBe(false)
  })
})

describe('progreso y textos', () => {
  it('porcentaje topado a 100', () => {
    expect(preorderProgress(info())).toBe(70)
    expect(preorderProgress(info({ reserved: 25 }))).toBe(100)
    expect(preorderProgress(NORMAL_PREORDER)).toBe(0)
  })
  it('etiquetas de avance y faltantes', () => {
    expect(preorderProgressLabel(info())).toBe('Van 7 de 10 piezas')
    expect(preorderProgressLabel(info({ reserved: 12 })))
      .toBe('¡Meta alcanzada! Van 12 de 10 piezas')
    expect(preorderMissingLabel(info())).toBe('Faltan 3 piezas para la meta')
    expect(preorderMissingLabel(info({ reserved: 9 }))).toBe('Falta 1 pieza para la meta')
    expect(preorderMissingLabel(info({ reserved: 10 }))).toBe('')
  })
  it('fecha de cierre en español', () => {
    // 20 dic 2026 es domingo.
    expect(preorderDateLabel('2026-12-20T18:00:00-06:00')).toBe('dom 20 dic')
    expect(preorderClosesLabel(info(), NOW)).toBe('Cierra el dom 20 dic')
    expect(preorderClosesLabel(info(), new Date('2026-12-21T00:00:00-06:00')))
      .toBe('Cerró el dom 20 dic')
    expect(preorderClosesLabel(NORMAL_PREORDER, NOW)).toBe('')
  })
})

describe('preorderFormError', () => {
  const base = { published: true, mode: 'preventa' as const, now: NOW }
  it('solo valida al publicar preventa', () => {
    expect(preorderFormError({ ...base, published: false, goal: '', closesAt: '' })).toBe('')
    expect(preorderFormError({ ...base, mode: 'normal', goal: '', closesAt: '' })).toBe('')
  })
  it('exige meta mayor que 0 y fecha futura', () => {
    expect(preorderFormError({ ...base, goal: '0', closesAt: '2026-12-20T18:00' }))
      .toContain('meta de piezas')
    expect(preorderFormError({ ...base, goal: '10', closesAt: '' }))
      .toContain('fecha de cierre')
    expect(preorderFormError({ ...base, goal: '10', closesAt: '2026-12-18T10:00' }))
      .toContain('futura')
    expect(preorderFormError({ ...base, goal: '10', closesAt: '2026-12-20T18:00' })).toBe('')
  })
})

describe('toDatetimeLocalValue', () => {
  it('convierte y tolera vacío', () => {
    expect(toDatetimeLocalValue(null)).toBe('')
    expect(toDatetimeLocalValue('no-es-fecha')).toBe('')
    const v = toDatetimeLocalValue('2026-12-20T18:30:00')
    expect(v).toBe('2026-12-20T18:30')
  })
})

describe('parsePreorderSummary y devolución', () => {
  it('lee el resumen con pedidos por devolver', () => {
    const rows = parsePreorderSummary([{
      product_id: 'p1', product_name: 'Blusa', image_url: '', published: true,
      goal: 10, reserved: 4, closes_at: '2026-12-17T18:00:00-06:00',
      goal_reached: false, closed: true,
      refunds: [
        { order_id: 'o1', folio: 'MS-ABC123', customer_name: 'Ana López',
          customer_phone: '7711234567', paid: '150.00', total: '300.00' },
        { order_id: 'o2', folio: 'MS-XYZ789', customer_name: 'Sin anticipo',
          customer_phone: '7711234568', paid: 0, total: 300 },
      ],
    }, { basura: true }])
    expect(rows).toHaveLength(1)
    expect(rows[0].state).toBe('cerrada-sin-meta')
    expect(rows[0].refunds).toHaveLength(1)
    expect(rows[0].refunds[0].paid).toBe(150)
    const msg = preorderRefundMessage('Modas Sophie', 'Blusa', rows[0].refunds[0])
    expect(msg).toContain('Hola, Ana')
    expect(msg).toContain('MS-ABC123')
    expect(msg).toContain('no se alcanzó la meta')
    expect(msg).toContain('$150.00')
  })
  it('tolera respuestas que no son lista', () => {
    expect(parsePreorderSummary(null)).toEqual([])
    expect(parsePreorderSummary({})).toEqual([])
  })
})
