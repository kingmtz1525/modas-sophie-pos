import { describe, expect, it } from 'vitest'
import { csvOf, type Biz, type Report } from './reportCsv'

const biz = (over: Partial<Biz>): Biz => ({
  business_id: 'b1', business: 'MODAS SOPHIE', sales_count: 10, sales_gross: 1000, discounts: 50,
  sales_total: 950, returns_value: 0, refunds_paid: 0, exchange_collected: 0, net_sales: 950,
  cogs: 400, gross_profit_estimated: 550, expenses: 100, operating_profit_estimated: 450,
  collected_at_sale: 950, credit_given: 200, credit_collections: 50, credit_pending_now: 150,
  cash_difference: 0, lines_without_known_cost: 0, share_net_sales_pct: 100,
  share_gross_profit_pct: 100, by_method: [{ method: 'Efectivo', amount: 950 }],
  by_branch: [{ branch_id: 's1', branch: 'Matriz', sales_count: 10, sales_total: 950 }],
  by_cashier: [{ cashier_id: 'c1', cashier: 'César', sales_count: 10, sales_total: 950 }],
  ...over,
})
const report = (businesses: Biz[]): Report => ({
  businesses,
  combined: {
    sales_total: 0, net_sales: 0, cogs: 0, gross_profit_estimated: 0, expenses: 0,
    operating_profit_estimated: 0, credit_pending_now: 0, cash_difference: 0,
  },
})

describe('csvOf (AUD-46)', () => {
  it('incluye cantidad de ventas, crédito otorgado y reembolsos', () => {
    const csv = csvOf(report([biz({ sales_count: 10, credit_given: 200, refunds_paid: 30 })]), null, 'enero')
    const lines = csv.split('\n')
    const header = lines.find((l) => l.includes('Negocio'))
    expect(header).toContain('Ventas (cantidad)')
    expect(header).toContain('Crédito otorgado')
    expect(header).toContain('Reembolsos')
    const row = lines.find((l) => l.includes('MODAS SOPHIE'))
    expect(row).toContain('"10"')
    expect(row).toContain('"200"')
    expect(row).toContain('"30"')
  })

  it('agrega la fila Consolidado cuando hay más de un negocio', () => {
    const csv = csvOf(report([biz({ sales_count: 10 }), biz({ business_id: 'b2', business: 'ACCESORIOS', sales_count: 4 })]), null, 'enero')
    const lines = csv.split('\n')
    const row = lines.find((l) => l.includes('Consolidado'))
    expect(row).toBeDefined()
    expect(row).toContain('"14"')
    // Cada negocio conserva sus propios números, no el consolidado.
    const modas = lines.find((l) => l.includes('MODAS SOPHIE'))
    expect(modas).toContain('"10"')
    expect(modas).not.toContain('"14"')
  })

  it('no agrega Consolidado con un solo negocio', () => {
    expect(csvOf(report([biz({})]), null, 'enero')).not.toContain('Consolidado')
  })

  it('incluye la comparación cuando hay período anterior', () => {
    const cur = report([biz({ net_sales: 950, sales_total: 950, operating_profit_estimated: 450 })])
    const old = report([biz({ net_sales: 500, sales_total: 500, operating_profit_estimated: 200 })])
    const csv = csvOf(cur, old, 'enero')
    expect(csv).toContain('Comparación con período anterior')
    const lines = csv.split('\n')
    const start = lines.findIndex((l) => l.includes('Comparación con período anterior'))
    const row = lines.slice(start).find((l) => l.includes('MODAS SOPHIE'))
    // El + inicial lleva comilla de protección (AUD-67), el valor está ahí.
    expect(row).toContain("'+90%")
  })

  it('sin período anterior no hay comparación', () => {
    expect(csvOf(report([biz({})]), null, 'enero')).not.toContain('Comparación')
  })

  it('sigue neutralizando fórmulas (AUD-67)', () => {
    const csv = csvOf(report([biz({ business: '=MAL' })]), null, 'enero')
    expect(csv).toContain("\"'=MAL\"")
  })
})
