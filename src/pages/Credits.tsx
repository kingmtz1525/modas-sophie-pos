import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { fetchAll, norm } from '../lib/fetchAll'
import { errText } from '../lib/errors'
import { dateTime, money } from '../lib/money'
import CreditModal from '../credits/CreditModal'
import { useUi } from '../ui/ui'

interface Row { credit_id: string; customer_id: string; customer_name: string | null; phone: string | null; ticket_no: number | null; original_amount: number; balance: number; created_at: string }

export default function Credits() {
  const { branch } = useAuth()
  const { err } = useUi()
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [tab, setTab] = useState<'open' | 'paid'>('open')
  const [open, setOpen] = useState<Row | null>(null)

  const load = useCallback(async () => {
    if (!branch) return
    try {
      // AUD-59: pestaña de créditos liquidados (vista v_credits_paid, migración 0012).
      const view = tab === 'open' ? 'v_credits_pending' : 'v_credits_paid'
      setRows(await fetchAll<Row>((a, b) => supabase.from(view).select('credit_id,customer_id,customer_name,phone,ticket_no,original_amount,balance,created_at').eq('branch_id', branch.id).order('created_at').order('credit_id').range(a, b)))
    } catch (e) { err(errText(e)) } finally { setLoading(false) }
  }, [branch, err, tab])
  useEffect(() => { void load() }, [load])

  const shown = useMemo(() => {
    const t = norm(q)
    // AUD-36: el nombre puede venir en null si el cliente está desactivado.
    return rows.filter((r) => !t || norm(r.customer_name ?? '').includes(t) || (r.phone ?? '').includes(t))
  }, [rows, q])
  const total = shown.reduce((s, r) => s + Number(r.balance), 0)
  const original = shown.reduce((s, r) => s + Number(r.original_amount), 0)

  if (!branch) return null
  return (
    <div className="stack-lg">
      <h1>Créditos · {branch.name}</h1>
      <div className="cat-chips">
        <button type="button" className={tab === 'open' ? 'cat-chip on' : 'cat-chip'} onClick={() => setTab('open')}>Pendientes</button>
        <button type="button" className={tab === 'paid' ? 'cat-chip on' : 'cat-chip'} onClick={() => setTab('paid')}>Liquidados</button>
      </div>
      <div className="row row-2">
        <div className="kpi"><span>{tab === 'open' ? 'Por cobrar' : 'Total liquidado'}</span><strong className={tab === 'open' ? 'amt-bad' : ''}>{money(tab === 'open' ? total : original)}</strong><small>{shown.length} crédito(s) {tab === 'open' ? 'pendiente(s)' : 'liquidado(s)'}</small></div>
        <div className="kpi"><span>Original otorgado</span><strong>{money(original)}</strong><small>en los créditos {tab === 'open' ? 'pendientes' : 'liquidados'}</small></div>
      </div>
      <input className="search" placeholder="Buscar cliente por nombre o teléfono" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar cliente por nombre o teléfono" />
      {loading ? <p className="muted">Cargando…</p> : shown.length === 0 ? (
        <div className="card"><p>{rows.length === 0 ? (tab === 'open' ? 'No hay créditos pendientes. Las ventas a crédito aparecerán aquí.' : 'No hay créditos liquidados.') : 'Sin resultados.'}</p></div>
      ) : (
        <div className="stack">
          {shown.map((r) => (
            tab === 'open' ? (
              <button key={r.credit_id} className="card card-btn prod-row" onClick={() => setOpen(r)}>
                <span className="prod-body">
                  <strong>{r.customer_name ?? 'Cliente desactivado'}</strong>
                  <small className="muted">{r.phone || 'Sin teléfono'}</small>
                  <small>{r.ticket_no ? `Venta #${r.ticket_no} · ` : ''}{dateTime(r.created_at)} · original {money(r.original_amount)}</small>
                </span>
                <span className="prod-stock"><strong className="big amt-bad">{money(r.balance)}</strong></span>
              </button>
            ) : (
              <div key={r.credit_id} className="card prod-row">
                <span className="prod-body">
                  <strong>{r.customer_name ?? 'Cliente desactivado'}</strong>
                  <small className="muted">{r.phone || 'Sin teléfono'}</small>
                  <small>{r.ticket_no ? `Venta #${r.ticket_no} · ` : ''}{dateTime(r.created_at)}</small>
                </span>
                <span className="prod-stock"><strong className="big">{money(r.original_amount)}</strong></span>
              </div>
            )
          ))}
        </div>
      )}
      {open && <CreditModal creditId={open.credit_id} customerName={open.customer_name ?? 'Cliente desactivado'} onClose={() => setOpen(null)} onChanged={() => void load()} />}
    </div>
  )
}
