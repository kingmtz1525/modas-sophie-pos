import { useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money } from '../lib/money'
import { useUi } from '../ui/ui'
import Ticket from '../pos/Ticket'
import ReturnModal from '../returns/ReturnModal'

interface Row { id: string; ticket_no: number; kind: string; total: number; credit_amount: number; created_at: string; customer_id: string | null }
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

export default function Sales() {
  const { business, branch, isOwner } = useAuth()
  const { err } = useUi()
  const [day, setDay] = useState(today())
  const [q, setQ] = useState('')
  const [f, setF] = useState<'all' | 'credit'>('all')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [names, setNames] = useState<Record<string, string>>({})
  const [payNames, setPayNames] = useState<Record<string, string>>({})
  const [open, setOpen] = useState<Row | null>(null)
  const [returning, setReturning] = useState<Row | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    if (!branch) return
    setRows(null)
    const from = new Date(`${day}T00:00:00`)
    const to = new Date(from); to.setDate(to.getDate() + 1)
    void (async () => {
      const [s, c] = await Promise.all([
        supabase.from('sales').select('id,ticket_no,kind,total,credit_amount,created_at,customer_id').eq('branch_id', branch.id)
          .gte('created_at', from.toISOString()).lt('created_at', to.toISOString()).order('created_at', { ascending: false }).limit(200),
        supabase.from('customers').select('id,name').eq('branch_id', branch.id).limit(1000),
      ])
      if (s.error) { err(errText(s.error)); setRows([]); return }
      const list = s.data as Row[]
      setRows(list)
      setNames(Object.fromEntries(((c.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name])))
      // Método de pago de cada ticket (puede ser combinado)
      if (list.length > 0 && business) {
        const [p, m] = await Promise.all([
          supabase.from('sale_payments').select('sale_id,payment_method_id').in('sale_id', list.map((r) => r.id)),
          supabase.from('payment_methods').select('id,name').eq('business_id', business.id),
        ])
        if (!p.error && !m.error) {
          const mn = Object.fromEntries(((m.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name]))
          const by: Record<string, string[]> = {}
          for (const r of (p.data ?? []) as { sale_id: string; payment_method_id: string }[]) {
            const n = mn[r.payment_method_id]
            if (n && !(by[r.sale_id] ?? []).includes(n)) (by[r.sale_id] ??= []).push(n)
          }
          setPayNames(Object.fromEntries(Object.entries(by).map(([k, v]) => [k, v.join(' + ')])))
        }
      } else setPayNames({})
    })()
  }, [business, branch, day, err, version])

  const shown = (rows ?? []).filter((r) => {
    if (f === 'credit' && r.credit_amount <= 0) return false
    const t = q.trim().toLowerCase()
    return !t || String(r.ticket_no).includes(t) || (r.customer_id ? (names[r.customer_id] ?? '').toLowerCase().includes(t) : false)
  })
  const creditCount = (rows ?? []).filter((r) => r.credit_amount > 0).length
  const total = shown.reduce((s, r) => s + r.total, 0)
  const creditTotal = shown.reduce((s, r) => s + r.credit_amount, 0)
  return (
    <div className="stack-lg">
      <div className="row between">
        <h1>{isOwner ? 'Ventas de la sucursal' : 'Mis ventas'}</h1>
        <div className="row">
          <button className="link" onClick={() => setDay(today())}>Hoy</button>
          <input type="date" value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} style={{ width: 'auto' }} />
        </div>
      </div>
      <div className="stack tools">
        <input className="search" placeholder="Buscar por folio o cliente" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="cat-chips">
          <button className={f === 'all' ? 'cat-chip on' : 'cat-chip'} onClick={() => setF('all')}>Todo · {(rows ?? []).length}</button>
          <button className={f === 'credit' ? 'cat-chip on' : 'cat-chip'} onClick={() => setF('credit')}>A crédito · {creditCount}</button>
        </div>
      </div>
      {rows === null ? <p className="muted">Cargando…</p> : shown.length === 0 ? <div className="card"><p>{rows.length === 0 ? 'No hay ventas ese día.' : 'Sin resultados.'}</p></div> : (
        <>
          <div className="row row-2">
            <div className="kpi"><span>Ventas del día</span><strong className="amt-accent">{money(total)}</strong><small>{shown.length} venta(s)</small></div>
            <div className="kpi"><span>A crédito</span><strong className="amt-bad">{money(creditTotal)}</strong><small>{creditCount} venta(s) a crédito</small></div>
          </div>
          <div className="stack">
            {shown.map((r) => (
              <div key={r.id} className="assign">
                <button className="card-btn sale-btn" onClick={() => setOpen(r)}>
                  <span className="sale-main">
                    <strong>Ticket #{r.ticket_no}</strong>{r.kind === 'quick' ? ' · rápida' : ''}
                    <small className="muted">{dateTime(r.created_at)}{payNames[r.id] ? ` · ${payNames[r.id]}` : r.credit_amount > 0 ? ' · A crédito' : ''}{r.customer_id && names[r.customer_id] ? ` · ${names[r.customer_id]}` : ''}</small>
                  </span>
                  <span className="right">
                    <strong className="sale-total">{money(r.total)}</strong>
                    {r.credit_amount > 0 && <><br /><small className="sale-credit">Crédito {money(r.credit_amount)}</small></>}
                  </span>
                </button>
                {isOwner && <button className="link" style={{ alignSelf: 'flex-start' }} onClick={() => setReturning(r)}>Devolución o cancelación</button>}
              </div>
            ))}
          </div>
        </>
      )}
      {returning && <ReturnModal saleId={returning.id} ticketNo={returning.ticket_no} onClose={() => setReturning(null)} onDone={() => setVersion((v) => v + 1)} />}
      {open && <Ticket saleId={open.id} customerName={open.customer_id ? names[open.customer_id] ?? null : null} onClose={() => setOpen(null)} />}
    </div>
  )
}
