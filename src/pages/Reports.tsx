import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { money } from '../lib/money'
import { Button, Field, useUi } from '../ui/ui'

interface Biz {
  business_id: string; business: string; sales_count: number; sales_gross: number; discounts: number; sales_total: number
  returns_value: number; refunds_paid: number; exchange_collected: number; net_sales: number; cogs: number
  gross_profit_estimated: number; expenses: number; operating_profit_estimated: number; collected_at_sale: number
  credit_given: number; credit_collections: number; credit_pending_now: number; cash_difference: number
  lines_without_known_cost: number; share_net_sales_pct: number; share_gross_profit_pct: number
  by_method: { method: string; amount: number }[]
  by_branch: { branch_id: string; branch: string; sales_count: number; sales_total: number }[]
  by_cashier: { cashier_id: string; cashier: string; sales_count: number; sales_total: number }[]
}
interface Report { businesses: Biz[]; combined: Record<'sales_total' | 'net_sales' | 'cogs' | 'gross_profit_estimated' | 'expenses' | 'operating_profit_estimated' | 'credit_pending_now' | 'cash_difference', number> }
type Preset = 'today' | 'week' | 'month' | 'custom'

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const day = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)

function rangeOf(preset: Preset, from: string, to: string): { from: Date; to: Date } | null {
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (preset === 'today') return { from: today, to: addDays(today, 1) }
  if (preset === 'week') return { from: addDays(today, -((today.getDay() + 6) % 7)), to: addDays(today, 1) }
  if (preset === 'month') return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: new Date(today.getFullYear(), today.getMonth() + 1, 1) }
  if (!from || !to || from > to) return null
  return { from: day(from), to: addDays(day(to), 1) }
}

const delta = (cur: number, prev: number) => (prev === 0 ? (cur === 0 ? '' : ' (nuevo)') : ` (${cur >= prev ? '+' : ''}${Math.round(((cur - prev) / Math.abs(prev)) * 100)}% vs. período anterior)`)

// AUD-16: estas piezas viven fuera del componente; definirlas dentro hacía
// que React las recreara en cada render y perdieran su estado.
const Line = ({ l, v, strong, tone, slim }: { l: string; v: string; strong?: boolean; tone?: 'accent' | 'ok' | 'bad'; slim?: boolean }) => (
  <div className={slim ? 'caja-sum-row' : 'row between'} style={strong ? { fontWeight: 700 } : undefined}>
    <span>{l}</span>
    <span className={tone === 'accent' ? 'amt-accent' : tone === 'ok' ? 'amt-ok' : tone === 'bad' ? 'amt-bad' : undefined}>{v}</span>
  </div>
)
const Kpi = ({ l, v, tone, sub }: { l: string; v: string; tone?: 'accent' | 'ok'; sub?: string }) => (
  <div className="kpi">
    <span>{l}</span>
    <strong className={tone === 'accent' ? 'amt-accent' : tone === 'ok' ? 'amt-ok' : undefined}>{v}</strong>
    {sub ? <small>{sub}</small> : null}
  </div>
)

function csvOf(r: Report, label: string) {
  // AUD-67: una celda que empieza con =, +, -, @, tabulador o retorno de carro
  // puede ejecutar fórmulas al abrir el CSV en Excel: se neutraliza con comilla.
  const q = (v: string | number) => {
    const s = String(v)
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
    return `"${safe.replace(/"/g, '""')}"`
  }
  const rows: (string | number)[][] = [['Reporte (estimaciones, no contabilidad definitiva)', label], []]
  rows.push(['Negocio', 'Ventas', 'Descuentos', 'Devoluciones', 'Cobro de cambios', 'Ventas netas', 'Costo', 'Ganancia bruta est.', 'Gastos', 'Ganancia operativa est.', 'Abonos cobrados', 'Por cobrar hoy', 'Diferencia de caja'])
  for (const b of r.businesses) rows.push([b.business, b.sales_total, b.discounts, b.returns_value, b.exchange_collected, b.net_sales, b.cogs, b.gross_profit_estimated, b.expenses, b.operating_profit_estimated, b.credit_collections, b.credit_pending_now, b.cash_difference])
  for (const b of r.businesses) {
    rows.push([], [`${b.business}: cobros por método`]); for (const m of b.by_method) rows.push([m.method, m.amount])
    rows.push([`${b.business}: ventas por sucursal`]); for (const x of b.by_branch) rows.push([x.branch, x.sales_count, x.sales_total])
    rows.push([`${b.business}: ventas por cajero`]); for (const x of b.by_cashier) rows.push([x.cashier, x.sales_count, x.sales_total])
  }
  return '\ufeff' + rows.map((row) => row.map(q).join(',')).join('\n')
}

export default function Reports() {
  const { businesses, branches } = useAuth()
  const { err } = useUi()
  const [preset, setPreset] = useState<Preset>('month')
  const [from, setFrom] = useState(ymd(new Date()))
  const [to, setTo] = useState(ymd(new Date()))
  const [businessId, setBusinessId] = useState('')
  const [branchId, setBranchId] = useState('')
  const [compare, setCompare] = useState(false)
  const [report, setReport] = useState<Report | null>(null)
  const [prev, setPrev] = useState<Report | null>(null)
  const [loading, setLoading] = useState(false)
  const [label, setLabel] = useState('')
  const [cashierNames, setCashierNames] = useState<Record<string, string>>({})
  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', [])

  useEffect(() => {
    // Nombre a mostrar de cada cajero (migración 0007). Si la columna aún no
    // existe, la consulta falla y se sigue usando el nombre registrado.
    supabase.from('profiles').select('id,display_name')
      .then(({ data, error }) => {
        if (error || !data) return
        setCashierNames(Object.fromEntries(
          (data as { id: string; display_name: string | null }[])
            .filter((x) => x.display_name?.trim())
            .map((x) => [x.id, (x.display_name as string).trim()]),
        ))
      })
  }, [])

  const run = useCallback(async () => {
    const r = rangeOf(preset, from, to)
    if (!r) return err('Elige un rango de fechas válido (la fecha inicial no puede ser mayor a la final)')
    setLoading(true)
    const call = (a: Date, b: Date) => supabase.rpc('owner_report', { p_from: a.toISOString(), p_to: b.toISOString(), p_business: businessId || null, p_branch: branchId || null, p_tz: tz })
    try {
      const span = r.to.getTime() - r.from.getTime()
      const [cur, old] = await Promise.all([call(r.from, r.to), compare ? call(new Date(r.from.getTime() - span), r.from) : Promise.resolve(null)])
      if (cur.error) throw cur.error
      if (old?.error) throw old.error
      setReport(cur.data as Report); setPrev(old ? (old.data as Report) : null)
      setLabel(`${ymd(r.from)} al ${ymd(addDays(r.to, -1))}`)
    } catch (e) { err(errText(e)) } finally { setLoading(false) }
  }, [preset, from, to, businessId, branchId, compare, tz, err])
  useEffect(() => { if (preset !== 'custom') void run() }, [preset, businessId, branchId, compare, run])

  const shownReport = useMemo(() => {
    if (!report) return null
    return {
      ...report,
      businesses: report.businesses.map((b) => ({
        ...b,
        by_cashier: b.by_cashier.map((x) => ({ ...x, cashier: cashierNames[x.cashier_id] ?? x.cashier })),
      })),
    }
  }, [report, cashierNames])

  const download = () => {
    if (!shownReport) return
    const blob = new Blob([csvOf(shownReport, label)], { type: 'text/csv;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = `reporte-${label.replace(/ /g, '')}.csv`; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  const prevOf = (id: string) => prev?.businesses.find((b) => b.business_id === id)
  const showCombined = report && report.businesses.length > 1

  return (
    <div className="stack-lg">
      <div className="row between"><h1>Reportes</h1>{shownReport && <Button onClick={download}>Exportar CSV</Button>}</div>

      <div className="card stack">
        <div className="tabs report-tabs">
          {([['today', 'Hoy'], ['week', 'Esta semana'], ['month', 'Este mes'], ['custom', 'Rango']] as const).map(([k, t]) => (
            <button key={k} className={preset === k ? 'tab on' : 'tab'} onClick={() => setPreset(k)}>{t}</button>
          ))}
        </div>
        {preset === 'custom' && (
          <div className="row">
            <Field label="Desde"><input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label="Hasta"><input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
            <Button onClick={() => void run()} busy={loading}>Ver</Button>
          </div>
        )}
        <div className="row">
          <Field label="Negocio">
            <select value={businessId} onChange={(e) => { setBusinessId(e.target.value); setBranchId('') }}>
              <option value="">Todos (consolidado)</option>
              {businesses.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </Field>
          {businessId && (
            <Field label="Sucursal">
              <select value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                <option value="">Todas</option>
                {branches.filter((b) => b.business_id === businessId).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </Field>
          )}
        </div>
        <button type="button" className={compare ? 'cat-chip on' : 'cat-chip'} onClick={() => setCompare(!compare)}>Comparar con período anterior</button>
      </div>

      <div className="alert alert-warn">Las ganancias son <strong>estimaciones</strong>: usan el costo de cada producto al momento de la venta.</div>
      {loading && <p className="muted">Calculando…</p>}

      {shownReport && (
        <>
          <p className="muted">Período: {label}</p>
          {shownReport.businesses.every((b) => b.sales_count === 0) && (
            <div className="card"><p>Sin ventas en este período.</p></div>
          )}
          {showCombined && (
            <div className="card stack">
              <h2>Consolidado de los negocios</h2>
              <div className="row row-2">
                <Kpi l="Ventas netas" v={money(shownReport.combined.net_sales)} tone="accent" sub={prev ? delta(shownReport.combined.net_sales, prev.combined.net_sales).trim() : undefined} />
                <Kpi l="Ganancia operativa" v={money(shownReport.combined.operating_profit_estimated)} tone="ok" />
              </div>
              <div className="caja-sum">
                <Line l="Costo de lo vendido" v={money(shownReport.combined.cogs)} slim />
                <Line l="Ganancia bruta estimada" v={money(shownReport.combined.gross_profit_estimated)} strong tone="accent" slim />
                <Line l="Gastos" v={money(shownReport.combined.expenses)} slim />
                <Line l="Por cobrar (a hoy)" v={money(shownReport.combined.credit_pending_now)} tone="bad" slim />
                <Line l="Diferencias de caja" v={money(shownReport.combined.cash_difference)} slim />
              </div>
            </div>
          )}
          {shownReport.businesses.map((b) => {
            const p = prevOf(b.business_id)
            return (
              <div key={b.business_id} className="card stack">
                <div className="row between"><h2>{b.business}</h2>{showCombined && <span className="badge on">{b.share_net_sales_pct}% de las ventas · {b.share_gross_profit_pct}% de la ganancia</span>}</div>
                <div className="row row-2">
                  <Kpi l="Ventas netas" v={money(b.net_sales)} tone="accent" sub={p ? delta(b.net_sales, p.net_sales).trim() : undefined} />
                  <Kpi l="Ganancia operativa" v={money(b.operating_profit_estimated)} tone="ok" />
                </div>
                <div className="caja-sum">
                  <Line l={`Ventas (${b.sales_count})`} v={money(b.sales_total)} slim />
                  <Line l="Descuentos incluidos" v={money(b.discounts)} slim />
                  <Line l="Devoluciones" v={`−${money(b.returns_value)}`} slim />
                  <Line l="Cobro por cambios de prendas" v={money(b.exchange_collected)} slim />
                  <Line l="Costo de lo vendido" v={money(b.cogs)} slim />
                  <Line l="Ganancia bruta estimada" v={money(b.gross_profit_estimated)} strong tone="accent" slim />
                  <Line l="Gastos" v={money(b.expenses)} slim />
                </div>
                <h3>Créditos y caja</h3>
                <div className="caja-sum">
                  <Line l="Ventas a crédito (otorgado)" v={money(b.credit_given)} slim />
                  <Line l="Abonos cobrados" v={money(b.credit_collections)} tone="ok" slim />
                  <Line l="Por cobrar hoy" v={money(b.credit_pending_now)} tone="bad" slim />
                  <Line l="Diferencias de caja" v={money(b.cash_difference)} slim />
                </div>
                {b.lines_without_known_cost > 0 && <div className="alert alert-warn">{b.lines_without_known_cost} línea(s) sin costo conocido cuentan con costo 0: la ganancia puede estar inflada.</div>}
                {b.by_method.length > 0 && <><h3>Dinero cobrado por método</h3><div className="caja-sum">{b.by_method.map((m) => <Line key={m.method} l={m.method} v={money(m.amount)} slim />)}</div></>}
                {b.by_branch.length > 0 && <><h3>Ventas por sucursal</h3><div className="caja-sum">{b.by_branch.map((x) => <Line key={x.branch_id} l={`${x.branch} (${x.sales_count})`} v={money(x.sales_total)} slim />)}</div></>}
                {b.by_cashier.length > 0 && <><h3>Ventas por cajero</h3><div className="caja-sum">{b.by_cashier.map((x) => <Line key={x.cashier_id} l={`${x.cashier} (${x.sales_count})`} v={money(x.sales_total)} slim />)}</div></>}
              </div>
            )
          })}
        </>
      )}
    </div>
  )
}
