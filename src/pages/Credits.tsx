import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { fetchAll, norm } from '../lib/fetchAll'
import { errText } from '../lib/errors'
import { dateTime, money } from '../lib/money'
import CreditModal from '../credits/CreditModal'
import { useUi } from '../ui/ui'

interface Row { credit_id: string; customer_id: string; customer_name: string; phone: string; ticket_no: number | null; original_amount: number; balance: number; created_at: string }

export default function Credits() {
  const { branch } = useAuth()
  const { err } = useUi()
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<Row | null>(null)

  const load = useCallback(async () => {
    if (!branch) return
    try {
      setRows(await fetchAll<Row>((a, b) => supabase.from('v_credits_pending').select('credit_id,customer_id,customer_name,phone,ticket_no,original_amount,balance,created_at').eq('branch_id', branch.id).order('created_at').order('credit_id').range(a, b)))
    } catch (e) { err(errText(e)) } finally { setLoading(false) }
  }, [branch, err])
  useEffect(() => { void load() }, [load])

  const shown = useMemo(() => {
    const t = norm(q)
    return rows.filter((r) => !t || norm(r.customer_name).includes(t) || r.phone.includes(t))
  }, [rows, q])
  const total = shown.reduce((s, r) => s + Number(r.balance), 0)

  if (!branch) return null
  return (
    <div className="stack-lg">
      <h1>Créditos pendientes · {branch.name}</h1>
      <div className="sum-box"><div className="sum-row"><span>Por cobrar ({shown.length} crédito{shown.length === 1 ? '' : 's'})</span><strong className="amt-bad">{money(total)}</strong></div></div>
      <input className="search" placeholder="Buscar cliente por nombre o teléfono" value={q} onChange={(e) => setQ(e.target.value)} />
      {loading ? <p className="muted">Cargando…</p> : shown.length === 0 ? (
        <div className="card"><p>{rows.length === 0 ? 'No hay créditos pendientes. Las ventas a crédito aparecerán aquí.' : 'Sin resultados.'}</p></div>
      ) : (
        <div className="grid">
          {shown.map((r) => (
            <button key={r.credit_id} className="card card-btn" onClick={() => setOpen(r)}>
              <div className="row between"><strong>{r.customer_name}</strong><strong className="amt-bad">{money(r.balance)}</strong></div>
              <small className="muted">{r.phone || 'Sin teléfono'}</small>
              <small>{r.ticket_no ? `Venta #${r.ticket_no} · ` : ''}{dateTime(r.created_at)} · original {money(r.original_amount)}</small>
            </button>
          ))}
        </div>
      )}
      {open && <CreditModal creditId={open.credit_id} customerName={open.customer_name} onClose={() => setOpen(null)} onChanged={() => void load()} />}
    </div>
  )
}
