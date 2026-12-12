import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money } from '../lib/money'
import { Button, Field, useUi } from '../ui/ui'
import { fetchOpenSession } from '../pos/data'
import { useBackToClose } from '../lib/backStack'
import { withTimeout } from '../lib/timeout'
import type { CashSession, CashSummary } from '../types'

interface Move { id: string; movement_type: 'income' | 'expense' | 'withdrawal'; amount: number; note: string; created_at: string }
interface Cut { id: string; cashier_id: string; opened_at: string; closed_at: string | null }
interface OpenSession { id: string; cashier_id: string; opened_at: string; opening_amount: number }
const TYPES = { income: 'Ingreso', expense: 'Egreso (gasto)', withdrawal: 'Retiro' } as const

/**
 * Modelo de caja (AUD-58, decidido y documentado): una caja abierta por
 * cajero y sucursal — cada cajero maneja su propio efectivo y solo puede
 * cerrar su caja. El resumen de un corte cerrado queda guardado en el
 * historial de cortes (últimos 10) y se consulta bajo demanda.
 */
export default function Caja() {
  const { profile, branch, business, isOwner } = useAuth()
  const { ok, err, confirm } = useUi()
  const [session, setSession] = useState<CashSession | null | undefined>(undefined)
  const [summary, setSummary] = useState<CashSummary | null>(null)
  const [moves, setMoves] = useState<Move[]>([])
  const [movesLimit, setMovesLimit] = useState(100)
  // AUD-58: historial de cortes cerrados, con su resumen bajo demanda.
  const [cuts, setCuts] = useState<Cut[]>([])
  const [cutNames, setCutNames] = useState<Record<string, string>>({})
  const [cutDetail, setCutDetail] = useState<{ id: string; s: CashSummary } | null>(null)
  // Regresar del teléfono: colapsa el resumen del corte abierto.
  useBackToClose(cutDetail !== null, () => setCutDetail(null))
  const [closed, setClosed] = useState<CashSummary | null>(null)
  // Solo dueño: cajas abiertas de los empleados en esta sucursal, para
  // poder cerrarlas si alguien se va sin cerrar (close_cash_session ya
  // permite al dueño cerrar caja ajena y registra closed_by).
  const [openSessions, setOpenSessions] = useState<OpenSession[]>([])
  const [openExpected, setOpenExpected] = useState<Record<string, number | null>>({})
  const [empCounted, setEmpCounted] = useState<Record<string, string>>({})
  const [empBusy, setEmpBusy] = useState<string | null>(null)
  const [opening, setOpening] = useState('')
  const [type, setType] = useState<keyof typeof TYPES>('expense')
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [counted, setCounted] = useState('')
  const [busy, setBusy] = useState(false)
  // Diferencia en vivo al cerrar: solo se puede calcular si el servidor
  // devolvió el esperado (AUD-39: a quien no es dueño no se lo devuelve).
  const countedNum = Number(counted)
  const liveDiff = counted !== '' && Number.isFinite(countedNum) && summary?.expected != null
    ? countedNum - summary.expected
    : null
  // Claves de idempotencia: un reintento con los mismos datos nunca duplica la operación
  const openKey = useRef(crypto.randomUUID())
  const moveKey = useRef(crypto.randomUUID())

  const load = useCallback(async () => {
    if (!branch || !profile) return
    try {
      const s = profile ? await fetchOpenSession(branch.id, profile.id) : null
      setSession(s)
      if (s) {
        const [sum, mv] = await Promise.all([
          supabase.rpc('cash_session_summary', { p_session: s.id }),
          // AUD-49: los movimientos se cargan de 100 en 100, con "Cargar más".
          supabase.from('cash_movements').select('id,movement_type,amount,note,created_at').eq('session_id', s.id).order('created_at', { ascending: false }).range(0, movesLimit - 1),
        ])
        if (sum.error) throw sum.error
        if (mv.error) throw mv.error
        setSummary(sum.data as CashSummary); setMoves(mv.data as Move[])
      } else { setSummary(null); setMoves([]) }
      const c = await supabase.from('cash_sessions').select('id,cashier_id,opened_at,closed_at').eq('branch_id', branch.id).eq('status', 'closed').order('closed_at', { ascending: false }).limit(10)
      if (c.error) throw c.error
      setCuts(c.data as Cut[])
      // Cajas abiertas de empleados (solo el dueño las ve: RLS + isOwner).
      let others: OpenSession[] = []
      if (isOwner) {
        const o = await supabase.from('cash_sessions').select('id,cashier_id,opened_at,opening_amount').eq('branch_id', branch.id).eq('status', 'open').neq('cashier_id', profile.id).order('opened_at')
        if (o.error) throw o.error
        others = o.data as OpenSession[]
        setOpenSessions(others)
        const sums = await Promise.all(others.map((x) => supabase.rpc('cash_session_summary', { p_session: x.id })))
        setOpenExpected(Object.fromEntries(others.map((x, i) => [x.id, sums[i].error ? null : (sums[i].data as CashSummary).expected])))
      } else { setOpenSessions([]); setOpenExpected({}) }
      const ids = [...new Set([...(c.data as Cut[]).map((x) => x.cashier_id), ...others.map((x) => x.cashier_id)])]
      if (ids.length > 0) {
        const p = await supabase.from('profiles').select('id,full_name,display_name').in('id', ids)
        if (!p.error) setCutNames(Object.fromEntries(((p.data ?? []) as { id: string; full_name: string; display_name: string | null }[]).map((x) => [x.id, x.display_name?.trim() || x.full_name])))
      }
    } catch (e) { err(errText(e)); setSession(null) }
  }, [branch, profile, isOwner, err, movesLimit])
  useEffect(() => { void load() }, [load])

  const open = async (e: FormEvent) => {
    e.preventDefault()
    if (!branch) return
    setBusy(true)
    // AUD-12: 30 s de límite; si se acaba, se comprueba si la caja quedó abierta.
    const { error } = await withTimeout(Promise.resolve(supabase.rpc('open_cash_session', { p_branch: branch.id, p_opening: Number(opening || 0), p_key: openKey.current })), 30000, 'Abrir la caja').catch((e2: unknown) => ({ error: e2 }))
    setBusy(false)
    if (error) {
      // AUD-08: la apertura pudo haberse registrado antes del error. Se
      // comprueba antes de mostrar el error, para no mentir al reintentar.
      const s = profile ? await fetchOpenSession(branch.id, profile.id) : null
      if (s) { openKey.current = crypto.randomUUID(); setOpening(''); setClosed(null); void load(); return ok('La caja ya está abierta.') }
      return err(errText(error))
    }
    openKey.current = crypto.randomUUID(); setOpening(''); setClosed(null); ok('Caja abierta'); void load()
  }

  const addMove = async (e: FormEvent) => {
    e.preventDefault()
    if (!session) return
    setBusy(true)
    const { error } = await withTimeout(Promise.resolve(supabase.rpc('record_cash_movement', { p_session: session.id, p_type: type, p_amount: Number(amount), p_note: note, p_key: moveKey.current })), 30000, 'Registrar el movimiento').catch((e2: unknown) => ({ error: e2 }))
    setBusy(false)
    // AUD-08: aunque falle, se recarga para que la lista refleje si el
    // movimiento quedó registrado (la clave de idempotencia evita duplicarlo).
    if (error) { void load(); return err(errText(error)) }
    moveKey.current = crypto.randomUUID(); setAmount(''); setNote(''); ok('Movimiento registrado'); void load()
  }

  const close = async (e: FormEvent) => {
    e.preventDefault()
    if (!session) return
    // AUD-76: una diferencia grande pide confirmación explícita con el importe.
    // AUD-39: el servidor ya no devuelve el esperado a quien no es dueño;
    // sin él no se puede calcular la diferencia y no se muestra el aviso.
    const countedAmt = Number(counted)
    const expected = summary?.expected ?? null
    const diff = expected == null ? null : (Number.isFinite(countedAmt) ? countedAmt - expected : 0)
    const closeMsg = diff != null && Math.abs(diff) > 500
      ? `La diferencia es de ${money(diff)} (más de $500). ¿Cerrar la caja de todos modos?`
      : '¿Cerrar la caja con el efectivo contado? Después ya no podrás registrar ventas en ella.'
    if (!(await confirm(closeMsg, { confirmText: 'Cerrar caja', danger: diff != null && Math.abs(diff) > 500 }))) return
    setBusy(true)
    const { data, error } = await withTimeout(Promise.resolve(supabase.rpc('close_cash_session', { p_session: session.id, p_counted: Number(counted) })), 30000, 'Cerrar la caja').catch((e2: unknown) => ({ data: null, error: e2 }))
    setBusy(false)
    if (error) {
      // AUD-08: el cierre pudo haberse registrado antes del error. Se recarga
      // y se busca el corte: si la caja ya está cerrada, se muestra el corte
      // en vez de un "No tienes permiso" engañoso al reintentar.
      await load()
      const sum = await supabase.rpc('cash_session_summary', { p_session: session.id })
      if (!sum.error && (sum.data as CashSummary).counted != null) {
        setClosed(sum.data as CashSummary); setCounted('')
        return ok('La caja ya estaba cerrada: el cierre se registró antes del error.')
      }
      return err(errText(error))
    }
    setClosed(data as CashSummary); setCounted(''); void load()
  }

  /** Dueño: cerrar la caja abierta de un empleado con el efectivo contado. */
  const closeEmployee = async (x: OpenSession) => {
    const countedAmt = Number(empCounted[x.id])
    if (empCounted[x.id] === undefined || empCounted[x.id] === '' || !Number.isFinite(countedAmt)) return err('Escribe el efectivo contado de esa caja')
    const name = cutNames[x.cashier_id] ?? 'Sin nombre'
    const expected = openExpected[x.id] ?? null
    const diff = expected == null ? null : countedAmt - expected
    const msg = diff != null && Math.abs(diff) > 500
      ? `La diferencia de la caja de ${name} es de ${money(diff)} (más de $500). ¿Cerrarla de todos modos?`
      : `¿Cerrar la caja de ${name} con ${money(countedAmt)} contados? Quedará registrado que la cerraste tú.`
    if (!(await confirm(msg, { confirmText: 'Cerrar caja', danger: diff != null && Math.abs(diff) > 500 }))) return
    setEmpBusy(x.id)
    const { data, error } = await withTimeout(Promise.resolve(supabase.rpc('close_cash_session', { p_session: x.id, p_counted: countedAmt })), 30000, 'Cerrar la caja').catch((e2: unknown) => ({ data: null, error: e2 }))
    setEmpBusy(null)
    if (error) { void load(); return err(errText(error)) }
    setClosed(data as CashSummary)
    setEmpCounted((c) => { const n = { ...c }; delete n[x.id]; return n })
    ok(`Caja de ${name} cerrada`)
    void load()
  }

  /** AUD-58: ver el resumen de un corte anterior (solo se carga al tocarlo). */
  const showCut = async (id: string) => {
    if (cutDetail?.id === id) { setCutDetail(null); return }
    const { data, error } = await supabase.rpc('cash_session_summary', { p_session: id })
    if (error) return err(errText(error))
    setCutDetail({ id, s: data as CashSummary })
  }

  if (session === undefined) return (
    <div className="stack" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
      ))}
    </div>
  )

  return (
    <div className="stack-lg narrow caja-page">
      <h1>Caja</h1>
      {closed && (
        <div className="card">
          <h2>Corte de caja</h2>
          {/* AUD-39: el efectivo esperado solo lo ve el dueño, también en el corte. */}
          <Summary s={closed} showExpected={isOwner} />
          {closed.difference != null && <p className={(closed.difference ?? 0) === 0 ? 'big caja-diff ok' : 'big caja-diff bad'}>Diferencia: {money(closed.difference)}</p>}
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
          <div className="card caja-open">
            <h2>Caja abierta</h2>
            <p className="muted">Desde {dateTime(session.opened_at)} · Fondo inicial {money(session.opening_amount)}</p>
            {summary && isOwner && <div className="caja-hero"><span>Efectivo esperado</span><strong>{money(summary.expected)}</strong></div>}
            {summary && <Summary s={summary} showExpected={false} hideOpening />}
          </div>
          <form className="card stack" onSubmit={addMove}>
            <h2>Registrar movimiento de efectivo</h2>
            <div className="pay-methods">
              {(Object.keys(TYPES) as (keyof typeof TYPES)[]).map((k) => (
                <button key={k} type="button" className={type === k ? 'pay-chip pay-chip-sub on' : 'pay-chip pay-chip-sub'} onClick={() => { setType(k); moveKey.current = crypto.randomUUID() }}>{TYPES[k]}</button>
              ))}
            </div>
            <input inputMode="decimal" required placeholder="Importe" value={amount} onChange={(e) => { setAmount(e.target.value.replace(/[^0-9.]/g, '')); moveKey.current = crypto.randomUUID() }} />
            <div className="quick-chips">
              {[50, 100, 200, 500].map((v) => (
                <button key={v} type="button" className={amount === String(v) ? 'quick-chip on' : 'quick-chip'} onClick={() => { setAmount(String(v)); moveKey.current = crypto.randomUUID() }}>${v}</button>
              ))}
            </div>
            <Field label="Concepto"><input maxLength={300} value={note} onChange={(e) => { setNote(e.target.value); moveKey.current = crypto.randomUUID() }} /></Field>
            <Button type="submit" busy={busy} disabled={!amount || !navigator.onLine}>Registrar</Button>
          </form>
          {moves.length > 0 && (
            <div className="card stack">
              <h2>Movimientos</h2>
              <ul className="plain">{moves.map((m) => <li key={m.id} className="row between"><span>{TYPES[m.movement_type]} · {m.note || 'Sin concepto'}<br /><small className="muted">{dateTime(m.created_at)}</small></span><strong className={m.movement_type === 'income' ? 'amt-ok' : 'amt-bad'}>{m.movement_type === 'income' ? '+' : '-'}{money(m.amount)}</strong></li>)}</ul>
              {moves.length >= movesLimit && <Button variant="ghost" onClick={() => setMovesLimit(movesLimit + 100)}>Cargar más movimientos</Button>}
            </div>
          )}
          <form className="card stack" onSubmit={close}>
            <h2>Cerrar caja</h2>
            <p className="muted">Cuenta el efectivo que hay en la caja y escríbelo. {isOwner ? '' : 'El sistema mostrará la diferencia al cerrar.'}</p>
            <Field label="Efectivo contado"><input inputMode="decimal" required value={counted} onChange={(e) => setCounted(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
            {liveDiff != null && (
              <p className={liveDiff === 0 ? 'big caja-diff ok' : liveDiff > 0 ? 'big caja-diff warn' : 'big caja-diff bad'}>
                {liveDiff === 0 ? 'Cuadra' : liveDiff > 0 ? `Sobrante ${money(liveDiff)}` : `Faltante ${money(-liveDiff)}`}
              </p>
            )}
            <Button type="submit" busy={busy} disabled={counted === '' || !navigator.onLine}>Cerrar caja</Button>
          </form>
        </>
      )}
      {isOwner && openSessions.length > 0 && (
        <div className="card stack">
          <h2>Cajas abiertas de empleados</h2>
          <p className="muted">Si alguien se fue sin cerrar, cuenta el efectivo y cierra su caja aquí. Queda registrado que la cerraste tú.</p>
          {openSessions.map((x) => (
            <div key={x.id} className="assign stack">
              <div className="row between"><strong>{cutNames[x.cashier_id] ?? 'Sin nombre'}</strong><span className="muted">{business?.name} · {branch?.name}</span></div>
              <p className="muted">Abierta desde {dateTime(x.opened_at)} · Fondo inicial {money(x.opening_amount)}{openExpected[x.id] != null ? ` · Efectivo esperado ${money(openExpected[x.id] as number)}` : ''}</p>
              <div className="row">
                <Field label="Efectivo contado"><input inputMode="decimal" value={empCounted[x.id] ?? ''} onChange={(e) => setEmpCounted((c) => ({ ...c, [x.id]: e.target.value.replace(/[^0-9.]/g, '') }))} /></Field>
                <Button variant="ghost" busy={empBusy === x.id} disabled={!empCounted[x.id] || !navigator.onLine} onClick={() => void closeEmployee(x)}>Cerrar su caja</Button>
              </div>
            </div>
          ))}
        </div>
      )}
      {cuts.length > 0 && (
        <div className="card stack">
          <h2>Historial de cortes</h2>
          {cuts.map((c) => (
            <div key={c.id} className="assign">
              <button type="button" className="link" onClick={() => void showCut(c.id)}>{cutNames[c.cashier_id] ?? 'Sin nombre'} · {dateTime(c.opened_at)} → {c.closed_at ? dateTime(c.closed_at) : 'sin cerrar'}</button>
              {cutDetail?.id === c.id && (
                <>
                  <Summary s={cutDetail.s} showExpected={isOwner} />
                  {cutDetail.s.difference != null && <p className={(cutDetail.s.difference ?? 0) === 0 ? 'big caja-diff ok' : 'big caja-diff bad'}>Diferencia: {money(cutDetail.s.difference)}</p>}
                </>
              )}
            </div>
          ))}
        </div>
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
