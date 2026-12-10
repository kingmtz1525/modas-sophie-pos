import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { fetchAll } from '../lib/fetchAll'
import { dateTime, money } from '../lib/money'
import { getDevice } from '../lib/device'
import { Icon } from '../ui/ui'
import { visibleItems } from '../layout/nav'
import { MoveModal, type Row as StockRow } from './Inventory'
import type { CashSummary } from '../types'

interface SaleRow { id: string; ticket_no: number; total: number; credit_amount: number; created_at: string; customer_id: string | null }
interface SessionRow { id: string; cashier_id: string; opened_at: string; opening_amount: number }
interface CreditRow { credit_id: string; customer_id: string; customer_name: string; phone: string; ticket_no: number | null; original_amount: number; balance: number; created_at: string }
interface LowRow { id: string; productId: string; name: string; detail: string; sku: string | null; stock: number; min: number; price: number; active: boolean }

const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const todayLabel = () => new Date().toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' })

/** Inicio ya no repite el menú lateral: es un tablero con lo importante de hoy, según quién lo ve. */
export default function Home() {
  const { profile, isOwner, business, branch, branches } = useAuth()
  const navigate = useNavigate()
  const [moving, setMoving] = useState<StockRow | null>(null)
  const noAccess = !isOwner && branches.length === 0
  const items = visibleItems({ isOwner, hasBranch: !!branch, allowExchanges: !!business?.allow_exchanges })
  const first = profile?.display_name?.trim() || (profile?.full_name || '').split(' ')[0]
  const canSell = !noAccess && items.some((n) => n.to === '/venta')
  const stockLink = isOwner ? '/catalogo' : '/inventario'
  // "Ver catálogo" es para vender: el dueño abre Inventario en modo venta
  // (la vista del cajero, con Agregar), y /catalogo queda solo para administrar.
  const sellLink = isOwner ? '/inventario?modo=venta' : '/inventario'

  const [loading, setLoading] = useState(true)
  // AUD-10: si la carga falla, se dice y no se muestran ceros como si fueran reales.
  const [loadError, setLoadError] = useState<string | null>(null)
  const [lowFailed, setLowFailed] = useState(false)
  const [creditsFailed, setCreditsFailed] = useState(false)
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
    setLoadError(null); setLowFailed(false); setCreditsFailed(false)
    const from = new Date(`${ymd(new Date())}T00:00:00`)
    const to = new Date(from); to.setDate(to.getDate() + 1)
    try {
      // Ventas de hoy: el servidor solo devuelve lo que cada rol puede ver
      // (el dueño ve toda la sucursal, el cajero solo las suyas).
      try {
        const rows = await fetchAll<SaleRow>((a, b) => supabase.from('sales').select('id,ticket_no,total,credit_amount,created_at,customer_id').eq('branch_id', branch.id)
          .gte('created_at', from.toISOString()).lt('created_at', to.toISOString()).order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b))
        setSales(rows)
      } catch { setLoadError('No se pudieron cargar las ventas de hoy.') }
      // Cajas abiertas en la sucursal
      const cs = await supabase.from('cash_sessions').select('id,cashier_id,opened_at,opening_amount').eq('branch_id', branch.id).eq('status', 'open')
      if (cs.error) {
        setLoadError('No se pudieron cargar las ventas de hoy.')
      } else {
        const list = cs.data as SessionRow[]
        setSessions(list)
        const mine = list.find((x) => x.cashier_id === profile.id)
        if (mine) {
          const sum = await supabase.rpc('cash_session_summary', { p_session: mine.id })
          if (sum.error) setLoadError('No se pudo cargar el resumen de tu caja.')
          else setSummary(sum.data as CashSummary)
        }
        // AUD-77: solo los nombres de los cajeros con caja abierta (más el propio),
        // con su nombre a mostrar cuando lo tengan (migración 0007).
        const ids = [...new Set([profile.id, ...list.map((x) => x.cashier_id)])]
        const pr = await supabase.from('profiles').select('id,full_name,display_name').in('id', ids)
        if (!pr.error) setNames(Object.fromEntries(((pr.data ?? []) as { id: string; full_name: string; display_name: string | null }[]).map((x) => [x.id, x.display_name?.trim() || x.full_name])))
      }
      // Existencias bajas: solo el dueño las ve en su dash; al cajero no
      // se le cargan (no las necesita para vender).
      if (isOwner) {
        try {
          const [v, p, st] = await Promise.all([
            fetchAll<{ id: string; product_id: string; sku: string | null; size: string; color: string; min_stock: number; is_active: boolean; sale_price: number }>((a, b) => supabase.from('product_variants').select('id,product_id,sku,size,color,min_stock,is_active,sale_price').eq('business_id', business.id).order('sku').order('id').range(a, b)),
            fetchAll<{ id: string; name: string }>((a, b) => supabase.from('products').select('id,name').eq('business_id', business.id).order('name').order('id').range(a, b)),
            fetchAll<{ variant_id: string; quantity: number }>((a, b) => supabase.from('stock_levels').select('variant_id,quantity').eq('branch_id', branch.id).order('variant_id').range(a, b)),
          ])
          const pm = new Map(p.map((x) => [x.id, x.name]))
          const sm = new Map(st.map((x) => [x.variant_id, x.quantity]))
          const rows: LowRow[] = v.map((x) => ({
            id: x.id, productId: x.product_id, name: pm.get(x.product_id) ?? '', detail: [x.size, x.color].filter(Boolean).join(' · '), sku: x.sku, stock: sm.get(x.id) ?? 0, min: x.min_stock, price: x.sale_price, active: x.is_active,
          })).filter((r) => r.stock <= r.min)
          setLowCount(rows.length)
          setLow([...rows].sort((a, b) => a.stock - b.stock || a.name.localeCompare(b.name)).slice(0, 5))
        } catch { setLowFailed(true) }
      }
      // Créditos pendientes por cobrar
      try {
        const cr = await fetchAll<CreditRow>((a, b) => supabase.from('v_credits_pending').select('credit_id,customer_id,customer_name,phone,ticket_no,original_amount,balance,created_at').eq('branch_id', branch.id).order('created_at').order('credit_id').range(a, b))
        setCreditsTotal(cr.reduce((s, r) => s + Number(r.balance), 0))
        setCreditsCount(cr.length)
        setCredits([...cr].sort((a, b) => Number(b.balance) - Number(a.balance)).slice(0, 5))
      } catch { setCreditsFailed(true) }
    } catch { setLoadError('No se pudo cargar tu día. Revisa tu conexión.') }
    finally { setLoading(false) }
  }, [business, branch, profile, isOwner])
  useEffect(() => { void load() }, [load])

  const salesTotal = useMemo(() => sales.reduce((s, r) => s + r.total, 0), [sales])
  const creditToday = useMemo(() => sales.reduce((s, r) => s + (r.credit_amount || 0), 0), [sales])
  const mySession = sessions.find((s) => s.cashier_id === profile?.id)
  const otherSessions = sessions.filter((s) => s.cashier_id !== profile?.id)
  // Esqueleto solo en la primera carga: al recargar, el día ya visible se
  // queda en pantalla hasta que llegan los datos nuevos.
  const hasData = sales.length > 0 || sessions.length > 0 || low.length > 0 || credits.length > 0

  return (
    <div className="stack-lg home">
      <div className="hero">
        <small>Hola{first ? `, ${first}` : ''} · {todayLabel()}</small>
        <strong>{noAccess ? 'Aún sin sucursal asignada' : business?.name}</strong>
        {!noAccess && branch && <span>{isOwner ? 'Panel de Dueño · Sucursal' : 'Punto de Venta · Vendedora'}</span>}
        {canSell && <Link className="hero-cta" to="/venta"><Icon name="cart" size={20} /> Vender ahora</Link>}
        {!noAccess && <Link className="hero-cta ghost" to={sellLink}><Icon name="tag" size={20} /> Ver productos</Link>}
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
          {loading && !hasData ? (
            <div className="stack" aria-hidden="true">
              <div className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /></div>
              <div className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
            </div>
          ) : (
            <>
              {loadError && (
                <div className="alert alert-err" role="alert">
                  {loadError} Las cifras de hoy no se pudieron cargar, así que no se muestran.
                  {' '}<button className="link" onClick={() => void load()}>Reintentar</button>
                </div>
              )}
              {!loadError && (
              <section className="stack">
                <h2 className="sec-title">{isOwner ? 'Hoy en la sucursal' : 'Mi día'}</h2>
                <div className={isOwner ? 'dash-stats' : 'dash-stats dash-stats-2'}>
                  <Link className={salesTotal > 0 ? 'dash-stat good' : 'dash-stat'} to="/ventas"><small>{isOwner ? 'Ventas hoy' : 'Mis ventas hoy'}</small><strong>{money(salesTotal)}<span className="cur"> MXN</span></strong><span>{sales.length} venta{sales.length === 1 ? '' : 's'}</span></Link>
                  <Link className="dash-stat" to="/creditos"><small>A crédito</small><strong>{money(creditToday)}</strong><span>de hoy</span></Link>
                  <Link className="dash-stat" to="/creditos"><small>Por cobrar</small><strong>{creditsFailed ? '—' : money(creditsTotal)}</strong><span>{creditsFailed ? 'no se pudo cargar' : creditsCount > 0 ? (creditsCount === 1 ? '1 crédito pendiente' : `${creditsCount} créditos pendientes`) : 'sin pendientes'}</span></Link>
                  {isOwner && <Link className="dash-stat low" to={stockLink} state={{ lowOnly: true }}><small>Por reponer</small><strong>{lowFailed ? '—' : lowCount}</strong><span>{lowFailed ? 'no se pudo cargar' : `variante${lowCount === 1 ? '' : 's'} con stock bajo`}</span></Link>}
                </div>
              </section>
              )}

              <section className="caja-block stack">
                <div className="row between"><h2>Mi caja</h2></div>
                {mySession ? (
                  <>
                    <p className="caja-meta"><span className="badge on">Abierta</span> · desde {dateTime(mySession.opened_at)} · fondo {money(mySession.opening_amount)}</p>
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

              {sales.length > 0 && (
                <section className="stack">
                  <div className="row between"><h2 className="sec-title">{isOwner ? 'Últimas ventas de hoy' : 'Mis últimas ventas'}</h2><Link className="link" to="/ventas">Ver todas</Link></div>
                  <div className="dash-list">
                    {sales.slice(0, 5).map((r) => (
                      <Link key={r.id} className="dash-row" to="/ventas">
                        <span><strong>Ticket #{r.ticket_no}</strong><br /><small className="muted">{dateTime(r.created_at)}</small></span>
                        <span className="right"><strong>{money(r.total)}</strong>{r.credit_amount > 0 && <><br /><small className="warn">Crédito {money(r.credit_amount)}</small></>}</span>
                      </Link>
                    ))}
                  </div>
                </section>
              )}

              {isOwner && lowFailed && (
                <section className="stack">
                  <div className="row between"><h2 className="sec-title">Por reponer</h2></div>
                  <p className="muted">No se pudo cargar el stock bajo. <button className="link" onClick={() => void load()}>Reintentar</button></p>
                </section>
              )}
              {isOwner && low.length > 0 && (
                <section className="stack">
                  <div className="row between"><h2 className="sec-title">Por reponer</h2><Link className="link" to={stockLink} state={{ lowOnly: true }}>Ver inventario</Link></div>
                  <div className="dash-list">
                    {low.map((r) => (
                      <div key={r.id} className="dash-row" role="button" tabIndex={0}
                        onClick={() => navigate(stockLink, { state: { lowOnly: true } })}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); navigate(stockLink, { state: { lowOnly: true } }) } }}>
                        <span><strong>{r.name}</strong><br /><small className="muted">{r.detail || 'Única'}</small></span>
                        <span className="dash-row-side">
                          <strong className={r.stock <= 0 ? 'bad' : 'warn'}>{r.stock} disp. · mín. {r.min}</strong>
                          <button type="button" className="btn-soft" onClick={(e) => { e.stopPropagation(); setMoving({ id: r.id, productId: r.productId, name: r.name, detail: r.detail, sku: r.sku, stock: r.stock, min: r.min, price: r.price, active: r.active }) }}>+ Stock</button>
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {creditsFailed && (
                <section className="stack">
                  <div className="row between"><h2 className="sec-title">Por cobrar</h2></div>
                  <p className="muted">No se pudieron cargar los créditos. <button className="link" onClick={() => void load()}>Reintentar</button></p>
                </section>
              )}
              {credits.length > 0 && (
                <section className="stack">
                  <div className="row between"><h2 className="sec-title">Por cobrar</h2><Link className="link" to="/creditos">Ver créditos</Link></div>
                  <div className="dash-list">
                    {credits.map((r) => (
                      <Link key={r.credit_id} className="dash-row" to="/creditos">
                        <span><strong>{r.customer_name}</strong><br /><small className="muted">{r.ticket_no ? `Venta #${r.ticket_no} · ` : ''}{r.phone || 'Sin teléfono'}</small></span>
                        <span className="right"><strong>{money(r.balance)}</strong></span>
                      </Link>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </>
      )}
      {moving && <MoveModal row={moving} onClose={() => setMoving(null)} reload={load} />}
    </div>
  )
}
