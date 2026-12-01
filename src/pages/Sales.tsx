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
  const { branch, isOwner } = useAuth()
  const { err } = useUi()
  const [day, setDay] = useState(today())
  const [rows, setRows] = useState<Row[] | null>(null)
  const [names, setNames] = useState<Record<string, string>>({})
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
      setRows(s.data as Row[])
      setNames(Object.fromEntries(((c.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name])))
    })()
  }, [branch, day, err, version])

  const total = (rows ?? []).reduce((s, r) => s + r.total, 0)
  return (
    <div className="stack-lg">
      <div className="row between">
        <h1>{isOwner ? 'Ventas de la sucursal' : 'Mis ventas'}</h1>
        <div className="row">
          <button className="link" onClick={() => setDay(today())}>Hoy</button>
          <input type="date" value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} style={{ width: 'auto' }} />
        </div>
      </div>
      {rows === null ? <p className="muted">Cargando…</p> : rows.length === 0 ? <div className="card"><p>No hay ventas ese día.</p></div> : (
        <>
          <div className="total-box"><span>{rows.length} venta(s)</span><strong>{money(total)}</strong></div>
          <div className="stack">
            {rows.map((r) => (
              <div key={r.id} className="card">
                <button className="card-btn row between" style={{ border: 0, background: 'none', padding: 0, font: 'inherit', width: '100%' }} onClick={() => setOpen(r)}>
                  <span><strong>Ticket #{r.ticket_no}</strong>{r.kind === 'quick' ? ' · rápida' : ''}<br /><small className="muted">{dateTime(r.created_at)}{r.customer_id && names[r.customer_id] ? ` · ${names[r.customer_id]}` : ''}</small></span>
                  <span className="right"><strong>{money(r.total)}</strong>{r.credit_amount > 0 && <><br /><small className="warn">Crédito {money(r.credit_amount)}</small></>}</span>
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
