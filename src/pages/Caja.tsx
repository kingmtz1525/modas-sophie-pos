import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money } from '../lib/money'
import { Button, Field, useUi } from '../ui/ui'
import { fetchOpenSession } from '../pos/data'
import type { CashSession, CashSummary } from '../types'

interface Move { id: string; movement_type: 'income' | 'expense' | 'withdrawal'; amount: number; note: string; created_at: string }
const TYPES = { income: 'Ingreso', expense: 'Egreso (gasto)', withdrawal: 'Retiro' } as const

export default function Caja() {
  const { profile, branch, isOwner } = useAuth()
  const { ok, err, confirm } = useUi()
  const [session, setSession] = useState<CashSession | null | undefined>(undefined)
  const [summary, setSummary] = useState<CashSummary | null>(null)
  const [moves, setMoves] = useState<Move[]>([])
  const [closed, setClosed] = useState<CashSummary | null>(null)
  const [opening, setOpening] = useState('')
  const [type, setType] = useState<keyof typeof TYPES>('expense')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [counted, setCounted] = useState('')
  const [busy, setBusy] = useState(false)
  // Claves de idempotencia: un reintento con los mismos datos nunca duplica la operación
  const openKey = useRef(crypto.randomUUID())
  const moveKey = useRef(crypto.randomUUID())

  const load = useCallback(async () => {
    if (!branch || !profile) return
    try {
      const s = await fetchOpenSession(branch.id, profile.id)
      setSession(s)
      if (s) {
        const [sum, mv] = await Promise.all([
          supabase.rpc('cash_session_summary', { p_session: s.id }),
          supabase.from('cash_movements').select('id,movement_type,amount,note,created_at').eq('session_id', s.id).order('created_at', { ascending: false }),
        ])
        if (sum.error) throw sum.error
        if (mv.error) throw mv.error
        setSummary(sum.data as CashSummary); setMoves(mv.data as Move[])
      } else { setSummary(null); setMoves([]) }
    } catch (e) { err(errText(e)); setSession(null) }
  }, [branch, profile, err])
  useEffect(() => { void load() }, [load])

  const open = async (e: FormEvent) => {
    e.preventDefault()
    if (!branch) return
    setBusy(true)
    const { error } = await supabase.rpc('open_cash_session', { p_branch: branch.id, p_opening: Number(opening || 0), p_key: openKey.current })
    setBusy(false)
    if (error) return err(errText(error))
    openKey.current = crypto.randomUUID(); setOpening(''); setClosed(null); ok('Caja abierta'); void load()
  }

  const addMove = async (e: FormEvent) => {
    e.preventDefault()
    if (!session) return
    setBusy(true)
    const { error } = await supabase.rpc('record_cash_movement', { p_session: session.id, p_type: type, p_amount: Number(amount), p_note: note, p_key: moveKey.current })
    setBusy(false)
    if (error) return err(errText(error))
    moveKey.current = crypto.randomUUID(); setAmount(''); setNote(''); ok('Movimiento registrado'); void load()
  }

  const close = async (e: FormEvent) => {
    e.preventDefault()
    if (!session) return
    if (!(await confirm('¿Cerrar la caja con el efectivo contado? Después ya no podrás registrar ventas en ella.', { confirmText: 'Cerrar caja' }))) return
    setBusy(true)
    const { data, error } = await supabase.rpc('close_cash_session', { p_session: session.id, p_counted: Number(counted) })
    setBusy(false)
    if (error) return err(errText(error))
    setClosed(data as CashSummary); setCounted(''); void load()
  }

  if (session === undefined) return <p className="muted">Cargando…</p>

  return (
    <div className="stack-lg narrow caja-page">
      <h1>Caja</h1>
      {closed && (
        <div className="card">
          <h2>Corte de caja</h2>
          <Summary s={closed} showExpected />
          <p className={(closed.difference ?? 0) === 0 ? 'big caja-diff ok' : 'big caja-diff bad'}>Diferencia: {money(closed.difference)}</p>
        </div>
      )}
      {!session ? (
        <form className="card stack" onSubmit={open}>
          <h2>Abrir caja</h2>
          <Field label="Fondo inicial en efectivo"><input inputMode="decimal" required value={opening} onChange={(e) => { setOpening(e.target.value.replace(/[^0-9.]/g, '')); openKey.current = crypto.randomUUID() }} /></Field>
          <div className="quick-chips">
            {[0, 200, 500, 1000].map((v) => (
              <button key={v} type="button" className={opening === String(v) ? 'quick-chip on' : 'quick-chip'} onClick={() => { setOpening(String(v)); openKey.current = crypto.randomUUID() }}>${v}</button>
            ))}
          </div>
          <Button type="submit" busy={busy} disabled={!navigator.onLine}>Abrir caja</Button>
        </form>
      ) : (
        <>
          <div className="card">
            <h2>Caja abierta</h2>
            <p className="muted">Desde {dateTime(session.opened_at)} · Fondo inicial {money(session.opening_amount)}</p>
            {summary && isOwner && <div className="caja-hero"><span>Efectivo esperado</span><strong>{money(summary.expected)}</strong></div>}
            {summary && <Summary s={summary} showExpected={false} hideOpening />}
          </div>
          <form className="card stack" onSubmit={addMove}>
            <h2>Registrar movimiento de efectivo</h2>
            <div className="row">
              <select value={type} onChange={(e) => { setType(e.target.value as keyof typeof TYPES); moveKey.current = crypto.randomUUID() }}>
                {(Object.keys(TYPES) as (keyof typeof TYPES)[]).map((k) => <option key={k} value={k}>{TYPES[k]}</option>)}
              </select>
              <input inputMode="decimal" required placeholder="Importe" value={amount} onChange={(e) => { setAmount(e.target.value.replace(/[^0-9.]/g, '')); moveKey.current = crypto.randomUUID() }} />
            </div>
            <Field label="Concepto"><input maxLength={300} value={note} onChange={(e) => { setNote(e.target.value); moveKey.current = crypto.randomUUID() }} /></Field>
            <Button type="submit" busy={busy} disabled={!amount || !navigator.onLine}>Registrar</Button>
          </form>
          {moves.length > 0 && (
            <div className="card stack">
              <h2>Movimientos</h2>
              <ul className="plain">{moves.map((m) => <li key={m.id} className="row between"><span>{TYPES[m.movement_type]} · {m.note || 'Sin concepto'}<br /><small className="muted">{dateTime(m.created_at)}</small></span><strong className={m.movement_type === 'income' ? 'amt-ok' : 'amt-bad'}>{m.movement_type === 'income' ? '+' : '-'}{money(m.amount)}</strong></li>)}</ul>
            </div>
          )}
          <form className="card stack" onSubmit={close}>
            <h2>Cerrar caja</h2>
            <p className="muted">Cuenta el efectivo que hay en la caja y escríbelo. {isOwner ? '' : 'El sistema mostrará la diferencia al cerrar.'}</p>
            <Field label="Efectivo contado"><input inputMode="decimal" required value={counted} onChange={(e) => setCounted(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
            <Button type="submit" busy={busy} disabled={counted === '' || !navigator.onLine}>Cerrar caja</Button>
          </form>
        </>
      )}
    </div>
  )
}

function Summary({ s, showExpected, hideOpening }: { s: CashSummary; showExpected: boolean; hideOpening?: boolean }) {
  const rows: [string, number, 'in' | 'out' | 'sub' | ''][] = [
    ['Importe inicial', s.opening, ''],
    ['Ventas', s.sales_total, 'in'],
    ['de las cuales a crédito', s.credit_given, 'sub'],
    ['Ingresos', s.income, 'in'],
    ['Egresos', s.expense, 'out'],
    ['Retiros', s.withdrawal, 'out'],
  ]
  const shown = hideOpening ? rows.filter(([k]) => k !== 'Importe inicial') : rows
  return (
    <div className="caja-sum">
      {shown.map(([k, v, tone]) => <div key={k} className={tone ? `caja-sum-row caja-sum-${tone}` : 'caja-sum-row'}><span>{k}</span><strong>{money(v)}</strong></div>)}
      {s.by_method.map((m) => <div key={m.method} className="caja-sum-row"><span>Cobrado en {m.method}</span><strong>{money(m.amount)}</strong></div>)}
      {showExpected && <div className="caja-sum-row caja-sum-total"><span>Efectivo esperado</span><strong>{money(s.expected)}</strong></div>}
      {s.counted != null && <div className="caja-sum-row caja-sum-total"><span>Efectivo contado</span><strong>{money(s.counted)}</strong></div>}
    </div>
  )
}
