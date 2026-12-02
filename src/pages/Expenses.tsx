import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money, parseMoney } from '../lib/money'
import { Button, Field, Modal, useUi } from '../ui/ui'

interface Expense { id: string; concept: string; amount: number; expense_date: string; session_id: string | null; created_by: string | null; created_at: string }
interface Session { id: string; cashier_id: string; opened_at: string }

const monthRange = (ym: string) => {
  const [y, m] = ym.split('-').map(Number)
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
  return { from: `${ym}-01`, to: next }
}

export default function Expenses() {
  const { branch } = useAuth()
  const { err } = useUi()
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7))
  const [rows, setRows] = useState<Expense[]>([])
  const [sessions, setSessions] = useState<Session[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)

  const load = useCallback(async () => {
    if (!branch || !/^\d{4}-\d{2}$/.test(month)) return
    const { from, to } = monthRange(month)
    try {
      const [e, s, p] = await Promise.all([
        supabase.from('expenses').select('id,concept,amount,expense_date,session_id,created_by,created_at').eq('branch_id', branch.id).gte('expense_date', from).lt('expense_date', to).order('expense_date', { ascending: false }).order('created_at', { ascending: false }).limit(500),
        supabase.from('cash_sessions').select('id,cashier_id,opened_at').eq('branch_id', branch.id).eq('status', 'open'),
        supabase.from('profiles').select('id,full_name'),
      ])
      if (e.error) throw e.error
      if (s.error) throw s.error
      setRows((e.data as Expense[]).map((x) => ({ ...x, amount: Number(x.amount) })))
      setSessions(s.data as Session[])
      setNames(Object.fromEntries(((p.data ?? []) as { id: string; full_name: string }[]).map((x) => [x.id, x.full_name])))
    } catch (x) { err(errText(x)) } finally { setLoading(false) }
  }, [branch, month, err])
  useEffect(() => { void load() }, [load])

  const total = useMemo(() => rows.reduce((s, r) => s + r.amount, 0), [rows])
  if (!branch) return null
  return (
    <div className="stack-lg">
      <div className="row between"><h1>Gastos · {branch.name}</h1><Button onClick={() => setCreating(true)}>Nuevo gasto</Button></div>
      <div className="row row-2 expenses-head">
        <Field label="Mes"><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} /></Field>
        <div className="sum-box grow"><div className="sum-row"><span>Total</span><strong className="amt-bad">{money(total)}</strong></div></div>
      </div>
      <p className="muted">Los gastos de caja de los cajeros también aparecen aquí y no se pueden editar ni borrar.</p>
      {loading ? <p className="muted">Cargando…</p> : rows.length === 0 ? <div className="card"><p>Sin gastos en este mes.</p></div> : (
        <div className="stack">
          {rows.map((r) => (
            <div key={r.id} className="assign">
              <div className="row between"><strong>{r.concept}</strong><strong className="amt-bad">{money(r.amount)}</strong></div>
              <small className="muted">{r.expense_date} · {r.created_by ? names[r.created_by] ?? '' : ''} · registrado {dateTime(r.created_at)}{r.session_id ? ' · de la caja' : ''}</small>
            </div>
          ))}
        </div>
      )}
      {creating && <NewExpense branchId={branch.id} sessions={sessions} names={names} onClose={() => setCreating(false)} onDone={() => { setCreating(false); void load() }} />}
    </div>
  )
}

function NewExpense({ branchId, sessions, names, onClose, onDone }: {
  branchId: string; sessions: Session[]; names: Record<string, string>; onClose: () => void; onDone: () => void
}) {
  const { err, ok } = useUi()
  const [concept, setConcept] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [session, setSession] = useState('')
  const [busy, setBusy] = useState(false)
  const key = useRef(crypto.randomUUID()) // un reintento tras un corte de internet no duplica el gasto
  const submit = async () => {
    const n = parseMoney(amount)
    if (concept.trim().length < 1) return err('Escribe el concepto del gasto')
    if (Number.isNaN(n) || n <= 0) return err('Escribe un importe mayor a cero')
    setBusy(true)
    const { error } = await supabase.rpc('register_expense', { p_branch: branchId, p_concept: concept.trim(), p_amount: n, p_date: date, p_session: session || null, p_key: key.current })
    setBusy(false)
    if (error) return err(errText(error))
    ok('Gasto registrado'); onDone()
  }
  return (
    <Modal title="Nuevo gasto" onClose={onClose}>
      <div className="stack">
        <Field label="Concepto"><input maxLength={200} value={concept} onChange={(e) => setConcept(e.target.value)} autoFocus /></Field>
        <div className="row row-2">
          <Field label="Importe"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Fecha"><input type="date" value={date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <Field label="¿Salió de una caja abierta?" hint="Si eliges una caja, el gasto baja su efectivo esperado.">
          <select value={session} onChange={(e) => setSession(e.target.value)}>
            <option value="">No, no salió de ninguna caja</option>
            {sessions.map((s) => <option key={s.id} value={s.id}>Caja de {names[s.cashier_id] ?? 'Sin nombre'} (abierta {dateTime(s.opened_at)})</option>)}
          </select>
        </Field>
      </div>
      <div className="modal-foot">
        <Button onClick={submit} busy={busy}>Registrar gasto</Button>
      </div>
    </Modal>
  )
}
