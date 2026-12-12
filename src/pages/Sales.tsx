import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money } from '../lib/money'
import { fetchAll } from '../lib/fetchAll'
import { Icon, useUi, EmptyState } from '../ui/ui'
import Ticket from '../pos/Ticket'
import ReturnModal from '../returns/ReturnModal'

interface Row { id: string; ticket_no: number; kind: string; status: string; total: number; credit_amount: number; created_at: string; customer_id: string | null }
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

export default function Sales() {
  const { business, branch, isOwner } = useAuth()
  const { err } = useUi()
  const [day, setDay] = useState(today())
  const [q, setQ] = useState('')
  const [f, setF] = useState<'all' | 'credit'>('all')
  const [method, setMethod] = useState<'all' | 'efectivo' | 'transferencia' | 'tarjeta'>('all')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [names, setNames] = useState<Record<string, string>>({})
  const [payNames, setPayNames] = useState<Record<string, string>>({})
  const [open, setOpen] = useState<Row | null>(null)
  const [returning, setReturning] = useState<Row | null>(null)
  const [version, setVersion] = useState(0)
  const [visible, setVisible] = useState(100)
  useEffect(() => { setVisible(100) }, [day, q, f, method])

  useEffect(() => {
    if (!branch) return
    // Sin vaciar la lista al cambiar de día: las ventas del día anterior se
    // quedan visibles hasta que llegan las nuevas.
    const from = new Date(`${day}T00:00:00`)
    const to = new Date(from); to.setDate(to.getDate() + 1)
    void (async () => {
      // AUD-30: sin .limit(200). Se traen todas las ventas del día (paginado
      // en el servidor con fetchAll); los totales se calculan sobre el día
      // completo y solo la lista se pagina en pantalla.
      const [s, c] = await Promise.all([
        fetchAll<Row>((a, b) => supabase.from('sales').select('id,ticket_no,kind,status,total,credit_amount,created_at,customer_id').eq('branch_id', branch.id)
          .gte('created_at', from.toISOString()).lt('created_at', to.toISOString()).order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b)),
        fetchAll<{ id: string; name: string }>((a, b) => supabase.from('customers').select('id,name').eq('branch_id', branch.id).order('name').order('id').range(a, b)),
      ]).catch((e: unknown) => { err(errText(e)); setRows([]); return [null, null] as const })
      if (!s || !c) return
      const list = s
      setRows(list)
      setNames(Object.fromEntries((c as { id: string; name: string }[]).map((x) => [x.id, x.name])))
      // Método de pago de cada ticket (puede ser combinado), en lotes de 200.
      if (list.length > 0 && business) {
        const m = await supabase.from('payment_methods').select('id,name').eq('business_id', business.id)
        if (!m.error) {
          const mn = Object.fromEntries(((m.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]))
          const by: Record<string, string[]> = {}
          for (let i = 0; i < list.length; i += 200) {
            const p = await supabase.from('sale_payments').select('sale_id,payment_method_id').in('sale_id', list.slice(i, i + 200).map((r) => r.id))
            if (p.error) break
            for (const r of (p.data ?? []) as { sale_id: string; payment_method_id: string }[]) {
              const n = mn[r.payment_method_id]
              if (n && !(by[r.sale_id] ?? []).includes(n)) (by[r.sale_id] ??= []).push(n)
            }
          }
          setPayNames(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.join(' + ')])))
        }
      } else setPayNames({})
    })()
  }, [business, branch, day, err, version])

  // Retroceder/avanzar un día (el de avanzar se deshabilita en el día actual).
  const shiftDay = (d: number) => {
    const dt = new Date(`${day}T00:00:00`)
    dt.setDate(dt.getDate() + d)
    setDay(`${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`)
  }
  // Filtro por método de pago según los métodos reales del ticket (payNames):
  // "Tarjeta" cubre Clip, Stori y el nombre genérico viejo "Tarjeta".
  const methodMatch = (r: Row) => {
    if (method === 'all') return true
    const n = payNames[r.id] ?? ''
    if (method === 'efectivo') return n.includes('Efectivo')
    if (method === 'transferencia') return n.includes('Transferencia')
    return n.includes('Clip') || n.includes('Stori') || n.includes('Tarjeta')
  }
  const shown = (rows ?? []).filter((r) => {
    if (f === 'credit' && r.credit_amount <= 0) return false
    if (!methodMatch(r)) return false
    const t = q.trim().toLowerCase()
    return !t || String(r.ticket_no).includes(t) || (r.customer_id ? (names[r.customer_id] ?? '').toLowerCase().includes(t) : false)
  })
  // AUD-01: las ventas canceladas se muestran con su distintivo, pero no
  // cuentan en los totales del día.
  // AUD-75: los KPI son del DÍA completo, no de la vista filtrada: buscar un
  // cliente o filtrar "A crédito" ya no cambia lo que dice "Ventas del día".
  const dayActive = (rows ?? []).filter((r) => r.status !== 'cancelled')
  const dayCancelledCount = (rows ?? []).length - dayActive.length
  const dayCreditCount = dayActive.filter((r) => r.credit_amount > 0).length
  // Contadores de los chips de método: sobre las ventas activas del día.
  const methodCount = (m: 'efectivo' | 'transferencia' | 'tarjeta') => dayActive.filter((r) => {
    const n = payNames[r.id] ?? ''
    if (m === 'efectivo') return n.includes('Efectivo')
    if (m === 'transferencia') return n.includes('Transferencia')
    return n.includes('Clip') || n.includes('Stori') || n.includes('Tarjeta')
  }).length
  const total = dayActive.reduce((s, r) => s + r.total, 0)
  const creditTotal = dayActive.reduce((s, r) => s + r.credit_amount, 0)
  const visibleRows = shown.slice(0, visible)
  return (
    <div className="stack-lg">
      <h1>{isOwner ? 'Ventas de la sucursal' : 'Mis ventas'}</h1>
      <div className="sales-date">
        <button type="button" className="cat-chip" onClick={() => setDay(today())}>Hoy</button>
        <button type="button" className="sales-day-btn" aria-label="Día anterior" onClick={() => shiftDay(-1)}>‹</button>
        <input type="date" value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Fecha" />
        <button type="button" className="sales-day-btn" aria-label="Día siguiente" disabled={day === today()} onClick={() => shiftDay(1)}>›</button>
      </div>
      <div className="stack tools">
        <div className="input-icon search-box">
          <Icon name="search" size={19} />
          <input placeholder="Buscar por folio o cliente" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar venta por folio o cliente" />
          {q && <button type="button" className="icon-btn" aria-label="Limpiar búsqueda" onClick={() => setQ('')}><Icon name="x" size={18} /></button>}
        </div>
        <div className="cat-chips">
          <button className={f === 'all' && method === 'all' ? 'cat-chip on' : 'cat-chip'} onClick={() => { setF('all'); setMethod('all') }}>Todo · {(rows ?? []).length}</button>
          <button className={f === 'credit' ? 'cat-chip on' : 'cat-chip'} onClick={() => setF('credit')}>A crédito · {dayCreditCount}</button>
          <button className={method === 'efectivo' ? 'cat-chip on' : 'cat-chip'} onClick={() => setMethod(method === 'efectivo' ? 'all' : 'efectivo')}>Efectivo · {methodCount('efectivo')}</button>
          <button className={method === 'transferencia' ? 'cat-chip on' : 'cat-chip'} onClick={() => setMethod(method === 'transferencia' ? 'all' : 'transferencia')}>Transferencia · {methodCount('transferencia')}</button>
          <button className={method === 'tarjeta' ? 'cat-chip on' : 'cat-chip'} onClick={() => setMethod(method === 'tarjeta' ? 'all' : 'tarjeta')}>Tarjeta · {methodCount('tarjeta')}</button>
        </div>
      </div>
      {rows === null ? (
        <div className="stack" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className="card empty-state">
          <span className="empty-icon"><Icon name="receipt" size={22} /></span>
          <p>No hay ventas ese día.</p>
          <Link className="btn btn-primary" to="/venta">Ir a Punto de venta</Link>
        </div>
      ) : (
        <>
          <div className="row row-2">
            <div className="kpi"><span>Ventas del día</span><strong className="amt-accent">{money(total)}</strong><small>{dayActive.length} venta(s){dayCancelledCount > 0 ? ` · ${dayCancelledCount} cancelada(s)` : ''}</small></div>
            <div className="kpi"><span>A crédito</span><strong className={creditTotal > 0 ? 'amt-warn' : undefined}>{money(creditTotal)}</strong><small>{dayCreditCount} venta(s) a crédito</small></div>
          </div>
          {shown.length === 0 ? <EmptyState icon="receipt"><p>Sin resultados.</p></EmptyState> : (
          <div className="stack">
            {visibleRows.map((r) => (
              <div key={r.id} className="sale-wrap">
                <button className="card-btn sale-btn" onClick={() => setOpen(r)}>
                  <span className="sale-main">
                    <strong>Ticket #{r.ticket_no}</strong>{r.kind === 'quick' ? ' · rápida' : ''}{r.status === 'cancelled' ? <span className="badge"> Cancelada</span> : ''}
                    <small className="muted">{dateTime(r.created_at)}{payNames[r.id] ? ` · ${payNames[r.id]}` : r.credit_amount > 0 ? ' · A crédito' : ''}{r.customer_id && names[r.customer_id] ? ` · ${names[r.customer_id]}` : ''}</small>
                  </span>
                  <span className="right">
                    <strong className="sale-total">{money(r.total)}</strong>
                    {r.credit_amount > 0 && <><br /><small className="sale-credit">Crédito {money(r.credit_amount)}</small></>}
                  </span>
                </button>
                {isOwner && r.status !== 'cancelled' && <button className="btn-soft" style={{ alignSelf: 'flex-start' }} onClick={() => setReturning(r)}>Devolución o cancelación</button>}
              </div>
            ))}
            {shown.length > visibleRows.length && (
              <button className="btn btn-ghost" onClick={() => setVisible((v) => v + 100)}>Mostrar más ({shown.length - visibleRows.length} restantes)</button>
            )}
          </div>
          )}
        </>
      )}
      {returning && <ReturnModal saleId={returning.id} ticketNo={returning.ticket_no} onClose={() => setReturning(null)} onDone={() => setVersion((v) => v + 1)} />}
      {open && <Ticket saleId={open.id} customerName={open.customer_id ? names[open.customer_id] ?? null : null} onClose={() => setOpen(null)} />}
    </div>
  )
}
