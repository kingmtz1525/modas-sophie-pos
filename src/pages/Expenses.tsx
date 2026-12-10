import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money, parseMoney } from '../lib/money'
import { fetchAll } from '../lib/fetchAll'
import { monthLocal, todayLocal } from '../lib/dates'
import { Button, Field, Modal, PickerField, useUi } from '../ui/ui'

interface Expense { id: string; concept: string; amount: number; expense_date: string; session_id: string | null; created_by: string | null; created_at: string }
interface Session { id: string; cashier_id: string; opened_at: string }

const monthRange = (ym: string) => {
  const [y, m] = ym.split('-').map(Number)
  const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
  return { from: `${ym}-01`, to: next }
}
/** AUD-50: moverse de mes con un toque, sin abrir el selector de mes. */
const shiftMonth = (ym: string, d: number) => {
  const [y, m] = ym.split('-').map(Number)
  const dt = new Date(y, m - 1 + d, 1)
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`
}

export default function Expenses() {
  const { branch, isOwner } = useAuth()
  const { err, ok, confirm } = useUi()
  const [month, setMonth] = useState(monthLocal())
  const [rows, setRows] = useState<Expense[]>([])
  const [sessions, setSessions] = useState<Session[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<Expense | null>(null)

  const load = useCallback(async () => {
    if (!branch || !/^\d{4}-\d{2}$/.test(month)) return
    const { from, to } = monthRange(month)
    try {
      const [e, s, p] = await Promise.all([
        fetchAll<Expense>((a, b) => supabase.from('expenses').select('id,concept,amount,expense_date,session_id,created_by,created_at').eq('branch_id', branch.id).gte('expense_date', from).lt('expense_date', to).order('expense_date', { ascending: false }).order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b)),
        supabase.from('cash_sessions').select('id,cashier_id,opened_at').eq('branch_id', branch.id).eq('status', 'open'),
        supabase.from('profiles').select('id,full_name,display_name'),
      ])
      if (s.error) throw s.error
      setRows(e.map((x) => ({ ...x, amount: Number(x.amount) })))
      setSessions(s.data as Session[])
      setNames(Object.fromEntries(((p.data ?? []) as { id: string; full_name: string; display_name: string | null }[]).map((x) => [x.id, x.display_name?.trim() || x.full_name])))
    } catch (x) { err(errText(x)) } finally { setLoading(false) }
  }, [branch, month, err])
  useEffect(() => { void load() }, [load])

  const total = useMemo(() => rows.reduce((s, r) => s + r.amount, 0), [rows])
  /** De qué caja salió un gasto: nombre del cajero de la sesión, o "De caja"
   *  si la sesión ya no está en la lista de abiertas. */
  const cashierOf = (sessionId: string | null) => {
    if (!sessionId) return null
    const s = sessions.find((x) => x.id === sessionId)
    const name = s ? names[s.cashier_id] : undefined
    return name ? `Caja · ${name}` : 'De caja'
  }
  /** AUD-04: eliminar un gasto (solo el dueño). Si salió de una caja, su
   *  movimiento de caja también se elimina para que el corte siga cuadrando. */
  const deleteExpense = async (r: Expense) => {
    if (!(await confirm(`¿Eliminar el gasto "${r.concept}" (${money(r.amount)})? Si salió de una caja, su movimiento de caja también se elimina.`, { confirmText: 'Eliminar', danger: true }))) return
    const { error } = await supabase.rpc('delete_expense', { p_expense: r.id })
    if (error) return err(errText(error))
    ok('Gasto eliminado')
    void load()
  }
  if (!branch) return null
  return (
    <div className="stack-lg">
      <h1>Gastos · {branch.name}</h1>
      <div className="expenses-month">
        <button type="button" className="sales-day-btn" aria-label="Mes anterior" onClick={() => setMonth(shiftMonth(month, -1))}>‹</button>
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="Mes" />
        <button type="button" className="sales-day-btn" aria-label="Mes siguiente" onClick={() => setMonth(shiftMonth(month, 1))}>›</button>
      </div>
      <div className="row between expenses-summary">
        <div className="sum-box grow"><div className="sum-row"><span>Total del mes</span><strong className="amt-bad">{money(total)}</strong></div></div>
        <Button onClick={() => setCreating(true)}>+ Nuevo gasto</Button>
      </div>
      {loading ? (
        <div className="stack" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
          ))}
        </div>
      ) : rows.length === 0 ? <div className="card"><p>Sin gastos en este mes.</p></div> : (
        <div className="stack">
          {rows.map((r) => {
            const cashier = cashierOf(r.session_id)
            return (
            <div key={r.id} className="assign">
              <div className="row between"><strong>{r.concept}</strong><span className="right">{cashier && <><span className="badge">{cashier}</span><br /></>}<strong className="amt-bad">{money(r.amount)}</strong></span></div>
              <small className="muted">{r.expense_date} · {r.created_by ? names[r.created_by] ?? '' : ''} · registrado {dateTime(r.created_at)}</small>
              {isOwner && (
                <div className="row">
                  <button type="button" className="link" onClick={() => setEditing(r)}>Editar</button>
                  <button type="button" className="link" style={{ color: 'var(--err)' }} onClick={() => void deleteExpense(r)}>Eliminar</button>
                </div>
              )}
            </div>
            )
          })}
        </div>
      )}
      {creating && <NewExpense branchId={branch.id} sessions={sessions} names={names} onClose={() => setCreating(false)} onDone={() => { setCreating(false); void load() }} />}
      {editing && <EditExpense expense={editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); void load() }} />}
    </div>
  )
}

/** AUD-04: corregir o eliminar un gasto (solo el dueño). */
function EditExpense({ expense, onClose, onDone }: { expense: Expense; onClose: () => void; onDone: () => void }) {
  const { err, ok } = useUi()
  const [concept, setConcept] = useState(expense.concept)
  const [amount, setAmount] = useState(String(expense.amount))
  const [date, setDate] = useState(expense.expense_date)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const n = parseMoney(amount)
    if (concept.trim().length < 1) return err('Escribe el concepto del gasto')
    if (Number.isNaN(n) || n <= 0) return err('Escribe un importe mayor a cero')
    if (!date) return err('Elige una fecha')
    setBusy(true)
    const { error } = await supabase.rpc('update_expense', { p_expense: expense.id, p_concept: concept.trim(), p_amount: n, p_date: date })
    setBusy(false)
    if (error) return err(errText(error))
    ok('Gasto actualizado'); onDone()
  }
  return (
    <Modal title="Editar gasto" onClose={onClose}>
      <div className="stack">
        <Field label="Concepto"><input maxLength={200} value={concept} onChange={(e) => setConcept(e.target.value)} /></Field>
        <div className="row row-2">
          <Field label="Importe"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Fecha"><input type="date" value={date} max={todayLocal()} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        {expense.session_id && <p className="muted">Este gasto salió de una caja: su movimiento de caja se actualizará con el mismo importe.</p>}
      </div>
      <div className="modal-foot">
        <Button onClick={save} busy={busy}>Guardar cambios</Button>
      </div>
    </Modal>
  )
}

function NewExpense({ branchId, sessions, names, onClose, onDone }: {
  branchId: string; sessions: Session[]; names: Record<string, string>; onClose: () => void; onDone: () => void
}) {
  const { err, ok } = useUi()
  const [concept, setConcept] = useState('')
  const [amount, setAmount] = useState('')
  const [date, setDate] = useState(todayLocal())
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
        <Field label="Concepto"><input maxLength={200} value={concept} onChange={(e) => setConcept(e.target.value)} /></Field>
        <div className="chip-row">
          {['Bolsas / Empaque', 'Servicios', 'Limpieza', 'Envíos', 'Renta'].map((s) => (
            <button type="button" key={s} className="cat-chip sm" onClick={() => setConcept(s)}>{s}</button>
          ))}
        </div>
        <div className="row row-2">
          <Field label="Importe"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="Fecha"><input type="date" value={date} max={todayLocal()} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <PickerField label="¿Salió de una caja abierta?" hint="Si eliges una caja, el gasto baja su efectivo esperado." value={session} onChange={setSession} options={[
          { value: '', label: 'No, no salió de ninguna caja' },
          ...sessions.map((s) => ({ value: s.id, label: `Caja de ${names[s.cashier_id] ?? 'Sin nombre'} (abierta ${dateTime(s.opened_at)})` })),
        ]} />
      </div>
      <div className="modal-foot">
        <Button onClick={submit} busy={busy}>Registrar gasto</Button>
      </div>
    </Modal>
  )
}
