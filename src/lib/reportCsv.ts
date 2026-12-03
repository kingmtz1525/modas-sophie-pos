// CSV de Reportes (AUD-46): incluye todo lo visible en pantalla — la
// tarjeta Consolidado, la cantidad de ventas, el crédito otorgado y los
// reembolsos — y, cuando está activa, la comparación con el período anterior.

export interface Biz {
  business_id: string; business: string; sales_count: number; sales_gross: number; discounts: number; sales_total: number
  returns_value: number; refunds_paid: number; exchange_collected: number; net_sales: number; cogs: number
  gross_profit_estimated: number; expenses: number; operating_profit_estimated: number; collected_at_sale: number
  credit_given: number; credit_collections: number; credit_pending_now: number; cash_difference: number
  lines_without_known_cost: number; share_net_sales_pct: number; share_gross_profit_pct: number
  by_method: { method: string; amount: number }[]
  by_branch: { branch_id: string; branch: string; sales_count: number; sales_total: number }[]
  by_cashier: { cashier_id: string; cashier: string; sales_count: number; sales_total: number }[]
}
export interface Report { businesses: Biz[]; combined: Record<'sales_total' | 'net_sales' | 'cogs' | 'gross_profit_estimated' | 'expenses' | 'operating_profit_estimated' | 'credit_pending_now' | 'cash_difference', number> }

const pct = (cur: number, prev: number) =>
  prev === 0 ? (cur === 0 ? '' : 'nuevo') : `${cur >= prev ? '+' : ''}${Math.round(((cur - prev) / Math.abs(prev)) * 100)}%`

export function csvOf(r: Report, prev: Report | null, label: string): string {
  // AUD-67: una celda que empieza con =, +, -, @, tabulador o retorno de carro
  // puede ejecutar fórmulas al abrir el CSV en Excel: se neutraliza con comilla.
  const q = (v: string | number) => {
    const s = String(v)
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
    return `"${safe.replace(/"/g, '""')}"`
  }
  const rows: (string | number)[][] = [['Reporte (estimaciones, no contabilidad definitiva)', label], []]
  const mainRow = (name: string, bs: Biz[]): (string | number)[] => {
    const sum = (f: (b: Biz) => number) => bs.reduce((s, b) => s + f(b), 0)
    return [
      name, sum((b) => b.sales_count), sum((b) => b.sales_total), sum((b) => b.discounts),
      sum((b) => b.returns_value), sum((b) => b.refunds_paid), sum((b) => b.exchange_collected),
      sum((b) => b.net_sales), sum((b) => b.cogs), sum((b) => b.gross_profit_estimated),
      sum((b) => b.expenses), sum((b) => b.operating_profit_estimated), sum((b) => b.credit_given),
      sum((b) => b.credit_collections), sum((b) => b.credit_pending_now), sum((b) => b.cash_difference),
    ]
  }
  rows.push(['Negocio', 'Ventas (cantidad)', 'Ventas', 'Descuentos', 'Devoluciones', 'Reembolsos', 'Cobro de cambios', 'Ventas netas', 'Costo', 'Ganancia bruta est.', 'Gastos', 'Ganancia operativa est.', 'Crédito otorgado', 'Abonos cobrados', 'Por cobrar hoy', 'Diferencia de caja'])
  for (const b of r.businesses) rows.push(mainRow(b.business, [b]))
  if (r.businesses.length > 1) rows.push(mainRow('Consolidado', r.businesses))
  for (const b of r.businesses) {
    rows.push([], [`${b.business}: cobros por método`]); for (const m of b.by_method) rows.push([m.method, m.amount])
    rows.push([`${b.business}: ventas por sucursal`]); for (const x of b.by_branch) rows.push([x.branch, x.sales_count, x.sales_total])
    rows.push([`${b.business}: ventas por cajero`]); for (const x of b.by_cashier) rows.push([x.cashier, x.sales_count, x.sales_total])
  }
  if (prev) {
    const cmpRow = (name: string, cur: Biz[], old: Biz[]): (string | number)[] => {
      const c = (f: (b: Biz) => number) => cur.reduce((s, b) => s + f(b), 0)
      const p = (f: (b: Biz) => number) => old.reduce((s, b) => s + f(b), 0)
      return [
        name,
        c((b) => b.net_sales), p((b) => b.net_sales), pct(c((b) => b.net_sales), p((b) => b.net_sales)),
        c((b) => b.sales_total), p((b) => b.sales_total), pct(c((b) => b.sales_total), p((b) => b.sales_total)),
        c((b) => b.operating_profit_estimated), p((b) => b.operating_profit_estimated),
        pct(c((b) => b.operating_profit_estimated), p((b) => b.operating_profit_estimated)),
      ]
    }
    rows.push([], ['Comparación con período anterior'])
    rows.push(['Negocio', 'Ventas netas ahora', 'Ventas netas antes', 'Cambio', 'Ventas ahora', 'Ventas antes', 'Cambio', 'Ganancia operativa ahora', 'Ganancia operativa antes', 'Cambio'])
    for (const b of r.businesses) {
      const p = prev.businesses.find((x) => x.business_id === b.business_id)
      rows.push(cmpRow(b.business, [b], p ? [p] : []))
    }
    if (r.businesses.length > 1) rows.push(cmpRow('Consolidado', r.businesses, prev.businesses))
  }
  return '\ufeff' + rows.map((row) => row.map(q).join(',')).join('\n')
}
