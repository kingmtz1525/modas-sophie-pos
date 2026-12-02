import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import { dateTime, money } from '../lib/money'
import { getDevice } from '../lib/device'
import { Icon } from '../ui/ui'
import { visibleItems } from '../layout/nav'
import type { CashSummary } from '../types'

interface SaleRow { id: string; ticket_no: number; total: number; credit_amount: number; created_at: string; customer_id: string | null }
interface SessionRow { id: string; cashier_id: string; opened_at: string; opening_amount: number }
interface CreditRow { credit_id: string; customer_id: string; customer_name: string; phone: string; ticket_no: number | null; original_amount: number; balance: number; created_at: string }
interface LowRow { id: string; name: string; detail: string; stock: number; min: number }

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const todayLabel = () => new Date().toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' })

/** Inicio ya no repite el menú lateral: es un tablero con lo importante de hoy, según quién lo ve. */
export default function Home() {
  const { profile, isOwner, business, branch, branches, canDiscount, canCollectPayments } = useAuth()
  const noAccess = !isOwner && branches.length === 0
  const items = visibleItems({ isOwner, hasBranch: !!branch, allowExchanges: !!business?.allow_exchanges })
  const first = (profile?.full_name || '').split(' ')[0]
  const canSell = !noAccess && items.some((n) => n.to === '/venta')
  const stockLink = isOwner ? '/catalogo' : '/inventario'

  const [loading, setLoading] = useState(true)
  const [sales, setSales] = useState<SaleRow[]>([])
  const [sessions, setSessions] = useState<SessionRow[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [summary, setSummary] = useState<CashSummary | null>(null)
  const [low, setLow] = useState<LowRow[]>([])
  const [lowCount, setLowCount] = useState(0)
  const [credits, setCredits] = useState<CreditRow[]>([])
  const [creditsTotal, setCreditsTotal] = useState(0)
  const [creditsCount, setCreditsCount] = useState(0)

  const load = useCallback(async () => {
    if (!business || !branch || !profile) return
    setLoading(true)
    const from = new Date(`${ymd(new Date())}T00:00:00`)
    const to = new Date(from); to.setDate(to.getDate() + 1)
    try {
      // Ventas de hoy: el servidor solo devuelve lo que cada rol puede ver
      // (el dueño ve toda la sucursal, el cajero solo las suyas).
      const s = await supabase.from('sales').select('id,ticket_no,total,credit_amount,created_at,customer_id').eq('branch_id', branch.id)
        .gte('created_at', from.toISOString()).lt('created_at', to.toISOString()).order('created_at', { ascending: false }).limit(200)
      if (!s.error) setSales(s.data as SaleRow[])
      // Cajas abiertas en la sucursal
      const cs = await supabase.from('cash_sessions').select('id,cashier_id,opened_at,opening_amount').eq('branch_id', branch.id).eq('status', 'open')
      if (!cs.error) {
        const list = cs.data as SessionRow[]
        setSessions(list)
        const mine = list.find((x) => x.cashier_id === profile.id)
        if (mine) {
          const sum = await supabase.rpc('cash_session_summary', { p_session: mine.id })
          if (!sum.error) setSummary(sum.data as CashSummary)
        }
        const pr = await supabase.from('profiles').select('id,full_name')
        if (!pr.error) setNames(Object.fromEntries(((pr.data ?? []) as { id: string; full_name: string }[]).map((x) => [x.id, x.full_name])))
      }
      // Existencias bajas: variantes con stock en o por debajo del mínimo
      try {
        const [v, p, st] = await Promise.all([
          fetchAll<{ id: string; product_id: string; sku: string; size: string; color: string; min_stock: number; is_active: boolean }>((a, b) => supabase.from('product_variants').select('id,product_id,sku,size,color,min_stock,is_active').eq('business_id', business.id).order('sku').order('id').range(a, b)),
          fetchAll<{ id: string; name: string }>((a, b) => supabase.from('products').select('id,name').eq('business_id', business.id).order('name').order('id').range(a, b)),
          fetchAll<{ variant_id: string; quantity: number }>((a, b) => supabase.from('stock_levels').select('variant_id,quantity').eq('branch_id', branch.id).order('variant_id').range(a, b)),
        ])
        const pm = new Map(p.map((x) => [x.id, x.name]))
        const sm = new Map(st.map((x) => [x.variant_id, x.quantity]))
        const rows: LowRow[] = v.filter((x) => isOwner || x.is_active).map((x) => ({
          id: x.id, name: pm.get(x.product_id) ?? '', detail: [x.size, x.color].filter(Boolean).join(' · '), stock: sm.get(x.id) ?? 0, min: x.min_stock,
        })).filter((r) => r.stock <= r.min)
        setLowCount(rows.length)
        setLow([...rows].sort((a, b) => a.stock - b.stock || a.name.localeCompare(b.name)).slice(0, 5))
      } catch { /* el tablero sigue con lo demás aunque falle el stock */ }
      // Créditos pendientes por cobrar
      try {
        const cr = await fetchAll<CreditRow>((a, b) => supabase.from('v_credits_pending').select('credit_id,customer_id,customer_name,phone,ticket_no,original_amount,balance,created_at').eq('branch_id', branch.id).order('created_at').order('credit_id').range(a, b))
        setCreditsTotal(cr.reduce((s, r) => s + Number(r.balance), 0))
        setCreditsCount(cr.length)
        setCredits([...cr].sort((a, b) => Number(b.balance) - Number(a.balance)).slice(0, 5))
      } catch { /* igual que arriba */ }
    } catch (e) { /* las secciones muestran lo que sí se pudo cargar */ void e }
    finally { setLoading(false) }
  }, [business, branch, profile, isOwner])
  useEffect(() => { void load() }, [load])

  const salesTotal = useMemo(() => sales.reduce((s, r) => s + r.total, 0), [sales])
  const creditToday = useMemo(() => sales.reduce((s, r) => s + (r.credit_amount || 0), 0), [sales])
  const mySession = sessions.find((s) => s.cashier_id === profile?.id)
  const otherSessions = sessions.filter((s) => s.cashier_id !== profile?.id)

  return (
    <div className="stack-lg">
      <div className="hero">
        <small>Hola{first ? `, ${first}` : ''} · {todayLabel()}</small>
        <strong>{noAccess ? 'Aún sin sucursal asignada' : business?.name}</strong>
        {!noAccess && branch && <span>{branch.name}</span>}
        {!isOwner && !noAccess && (
          <div className="chips">
            <span className={canDiscount ? 'chip on' : 'chip'}>Descuentos {canDiscount ? 'sí' : 'no'}</span>
            <span className={canCollectPayments ? 'chip on' : 'chip'}>Abonos {canCollectPayments ? 'sí' : 'no'}</span>
          </div>
        )}
        {canSell && <Link className="hero-cta" to="/venta"><Icon name="cart" size={20} /> Vender ahora</Link>}
      </div>

      {noAccess && (
        <div className="card alert-warn">
          <strong>Pide al dueño que te asigne tu lugar de trabajo</strong>
          <p>Cuando lo haga, aquí aparecerán tus secciones.</p>
        </div>
      )}
      {!isOwner && !getDevice() && !noAccess && (
        <Link className="banner" to="/cuenta"><Icon name="lock" /><span><strong>Activa tu PIN</strong><br /><small>Entra sin escribir tu contraseña cada vez</small></span><Icon name="chevron" /></Link>
      )}

      {!noAccess && branch && (
        <>
          {loading ? <p className="muted">Cargando tu día…</p> : (
            <>
              <section className="stack">
                <h2 className="sec-title">{isOwner ? 'Hoy en la sucursal' : 'Mi día'}</h2>
                <div className="dash-stats">
                  <div className="dash-stat good"><small>{isOwner ? 'Ventas hoy' : 'Mis ventas hoy'}</small><strong>{money(salesTotal)}</strong><span>{sales.length} venta{sales.length === 1 ? '' : 's'}</span></div>
                  <div className="dash-stat"><small>A crédito hoy</small><strong>{money(creditToday)}</strong><span>por cobrar de hoy</span></div>
                  <div className="dash-stat"><small>Por cobrar</small><strong>{money(creditsTotal)}</strong><span>{creditsCount > 0 ? `${creditsCount} crédito${creditsCount === 1 ? '' : 's'} pendientes` : 'sin pendientes'}</span></div>
                  <div className="dash-stat low"><small>Por reponer</small><strong>{lowCount}</strong><span>variante{lowCount === 1 ? '' : 's'} con stock bajo</span></div>
                </div>
              </section>

              <section className="caja-block stack">
                <div className="row between"><h2>Mi caja</h2></div>
                {mySession ? (
                  <>
                    <p><span className="badge on">Abierta</span> · desde {dateTime(mySession.opened_at)} · fondo {money(mySession.opening_amount)}</p>
                    {summary && (
                      <>
                        <div className="row between"><span>Ventas en esta caja ({summary.sales_count})</span><strong>{money(summary.sales_total)}</strong></div>
                        {isOwner && <div className="row between"><span>Efectivo esperado</span><strong>{money(summary.expected)}</strong></div>}
                      </>
                    )}
                  </>
                ) : (
                  <p className="muted">Tu caja está cerrada. Ábrela para poder vender.</p>
                )}
                {isOwner && otherSessions.length > 0 && (
                  <p className="muted">También abiertas: {otherSessions.map((s) => names[s.cashier_id] ?? 'Sin nombre').join(', ')}</p>
                )}
                <Link className="btn btn-primary" to="/caja">Ir a Caja</Link>
              </section>

              <section className="stack">
                <div className="row between"><h2 className="sec-title">{isOwner ? 'Últimas ventas de hoy' : 'Mis últimas ventas'}</h2><Link className="link" to="/ventas">Ver todas</Link></div>
                {sales.length === 0 ? (
                  <div className="card"><p>Aún no hay ventas hoy.</p></div>
                ) : (
                  <div className="dash-list">
                    {sales.slice(0, 5).map((r) => (
                      <Link key={r.id} className="dash-row" to="/ventas">
                        <span><strong>Ticket #{r.ticket_no}</strong><br /><small className="muted">{dateTime(r.created_at)}</small></span>
                        <span className="right"><strong>{money(r.total)}</strong>{r.credit_amount > 0 && <><br /><small className="warn">Crédito {money(r.credit_amount)}</small></>}</span>
                      </Link>
                    ))}
                  </div>
                )}
              </section>

              <section className="stack">
                <div className="row between"><h2 className="sec-title">Por reponer</h2><Link className="link" to={stockLink}>Ver inventario</Link></div>
                {low.length === 0 ? (
                  <div className="card"><p>Todo en orden: ninguna variante está por debajo de su mínimo.</p></div>
                ) : (
                  <div className="dash-list">
                    {low.map((r) => (
                      <Link key={r.id} className="dash-row" to={stockLink}>
                        <span><strong>{r.name}</strong><br /><small className="muted">{r.detail || 'Única'}</small></span>
                        <span className="right"><strong className={r.stock <= 0 ? 'bad' : 'warn'}>{r.stock} disp.</strong><br /><small className="muted">mín. {r.min}</small></span>
                      </Link>
                    ))}
                  </div>
                )}
              </section>

              <section className="stack">
                <div className="row between"><h2 className="sec-title">Por cobrar</h2><Link className="link" to="/creditos">Ver créditos</Link></div>
                {credits.length === 0 ? (
                  <div className="card"><p>Sin créditos pendientes.</p></div>
                ) : (
                  <div className="dash-list">
                    {credits.map((r) => (
                      <Link key={r.credit_id} className="dash-row" to="/creditos">
                        <span><strong>{r.customer_name}</strong><br /><small className="muted">{r.ticket_no ? `Venta #${r.ticket_no} · ` : ''}{r.phone || 'Sin teléfono'}</small></span>
                        <span className="right"><strong>{money(r.balance)}</strong></span>
                      </Link>
                    ))}
                  </div>
                )}
              </section>
            </>
          )}
        </>
      )}
    </div>
  )
}
