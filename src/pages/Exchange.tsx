import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { money, round2 } from '../lib/money'
import { cardMethods, cardProviders, methodSelection, PAY_GROUP_LABELS, payGroups, type PayGroupKind } from '../lib/payGroups'
import { norm } from '../lib/fetchAll'
import { usePosData, type VariantRow } from '../pos/data'
import { Button, Field, useUi } from '../ui/ui'

function Pick({ step, label, rows, stock, value, onPick, showPrice }: {
  step: number; label: string; rows: VariantRow[]; stock: Record<string, number>; value: VariantRow | null; onPick: (v: VariantRow | null) => void; showPrice?: boolean
}) {
  const [q, setQ] = useState('')
  const hits = useMemo(() => {
    // AUD-57: búsqueda sin acentos, como en Venta.
    const terms = norm(q).split(/\s+/).filter(Boolean)
    return terms.length ? rows.filter((r) => terms.every((t) => r.haystack.includes(t))).slice(0, 8) : []
  }, [q, rows])
  if (value) return (
    <div className="stack"><h2><span className="step-n">{step}</span> {label}</h2>
      <div className="assign row between"><span>{value.label}<br /><small className="muted">{value.sku}{showPrice ? ` · ${money(value.sale_price)} · ${stock[value.id] ?? 0} disp.` : ''}</small></span>
        <button className="link" onClick={() => { onPick(null); setQ('') }}>Cambiar</button></div></div>
  )
  return (
    <div className="stack"><h2><span className="step-n">{step}</span> {label}</h2>
      <input className="search" placeholder="Buscar por nombre, SKU, talla o color" value={q} onChange={(e) => setQ(e.target.value)} aria-label={label} />
      {q.trim() !== '' && hits.length === 0 && <p className="muted">Sin resultados para “{q.trim()}”.</p>}
      {hits.map((r) => {
        // AUD-57: la prenda nueva sin existencias no se puede elegir.
        const out = showPrice && (stock[r.id] ?? 0) <= 0
        return (
          <button key={r.id} className="assign card-btn" style={{ textAlign: 'left' }} disabled={out} onClick={() => onPick(r)}>
            {r.label}<br /><small className="muted">{r.sku}{showPrice ? ` · ${money(r.sale_price)} · ${stock[r.id] ?? 0} disp.` : ''}</small>
          </button>
        )
      })}
    </div>
  )
}

/** Cambio de prenda por otra talla, color o modelo (solo negocios con cambios habilitados). Una unidad por cambio. */
export default function Exchange() {
  const { business, branch } = useAuth()
  const { ok, err } = useUi()
  const { loading, error, rows, stock, methods, session, reload } = usePosData()
  // Selector agrupado como Cobrar: grupos en una línea (Efectivo / Tarjeta /
  // Transferencia) y sub-fila con TODOS los métodos de tarjeta al tocar Tarjeta.
  // Los useMemo van antes de los retornos tempranos (regla de los hooks).
  const groups = useMemo(() => payGroups(methods), [methods])
  const cards = useMemo(() => cardMethods(methods), [methods])
  const [ticket, setTicket] = useState('')
  const [orig, setOrig] = useState<VariantRow | null>(null)
  const [next, setNext] = useState<VariantRow | null>(null)
  const [due, setDue] = useState<number | null>(null)
  const [methodId, setMethodId] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const key = useRef(crypto.randomUUID()) // el reintento tras un corte de internet no repite el cambio

  if (!business || !branch) return null
  if (!business.allow_exchanges) return <div className="card"><p>Los cambios de prendas no están habilitados para este negocio.</p></div>
  if (loading) return <p className="muted">Cargando…</p>
  if (error) return <div className="alert alert-err">{error}</div>
  if (!session) return <div className="alert alert-warn">Para registrar un cambio necesitas una caja abierta. <Link className="link" to="/caja">Ir a Caja</Link></div>

  const cashMethod = methods.find((m) => m.kind === 'cash') ?? methods[0]
  const sel = methodSelection(methodId, methods)
  const selectGroup = (kind: PayGroupKind) => {
    const m = kind === 'card'
      ? (cardProviders(methods)[0] ?? cards[0])
      : groups.find((g) => g.kind === kind)?.methods[0]
    if (m) setMethodId(m.id)
  }
  const send = async (payments: { method_id: string; amount: number }[]) => {
    const t = Number(ticket)
    if (!Number.isInteger(t) || t < 1) return err('Escribe el número de ticket de la venta original')
    if (!orig || !next) return err('Elige la prenda que devuelve el cliente y la prenda nueva')
    setBusy(true)
    try {
      const { data, error: e } = await supabase.rpc('create_exchange', {
        p_branch: branch.id, p_session: session.id, p_ticket: t, p_original_variant: orig.id, p_new_variant: next.id, p_payments: payments, p_key: key.current,
      })
      if (e) throw e
      setResult((data as { message: string }).message); ok('Cambio registrado')
      setTicket(''); setOrig(null); setNext(null); setDue(null); key.current = crypto.randomUUID(); void reload()
    } catch (e) {
      // AUD-11: la diferencia llega como dato estructurado en el detalle del
      // error (migración 0010: DETAIL 'amount_due=123.45'). Ya no se adivina
      // con una expresión regular sobre el mensaje; el regex queda solo como
      // compatibilidad con servidores sin la migración.
      const details = String((e as { details?: unknown } | null)?.details ?? '')
      const dm = /amount_due=([0-9.]+)/.exec(details)
      if (dm) { setDue(round2(Number(dm[1]))); setMethodId((c) => c || cashMethod?.id || ''); setResult(null); return }
      const m = /debe pagar \$([0-9.,]+)/.exec(String((e as { message?: unknown } | null)?.message ?? ''))
      if (m) { setDue(round2(Number(m[1].replace(/,/g, '')))); setMethodId((c) => c || cashMethod?.id || ''); setResult(null) } else err(errText(e))
    } finally { setBusy(false) }
  }

  return (
    <div className="stack-lg narrow exchange-page">
      <h1>Cambio de prenda</h1>
      {result && <div className="alert alert-ok" role="status">{result}</div>}
      <div className="card stack">
        <h2><span className="step-n">1</span> Venta original</h2>
        <Field label="Número de ticket de la venta original"><input inputMode="numeric" value={ticket} onChange={(e) => { setTicket(e.target.value); setDue(null) }} /></Field>
      </div>
      <div className="card stack">
        <Pick step={2} label="Prenda que devuelve el cliente" rows={rows} stock={stock} value={orig} onPick={(v) => { setOrig(v); setDue(null) }} />
      </div>
      <div className="card stack">
        <Pick step={3} label="Prenda nueva que se lleva" rows={rows} stock={stock} value={next} onPick={(v) => { setNext(v); setDue(null) }} showPrice />
        {due === null ? (
          <Button onClick={() => send([])} busy={busy} disabled={!navigator.onLine}>Registrar cambio</Button>
        ) : (
          <div className="stack">
            <div className="sum-box">
              <div className="sum-row"><span>Diferencia a pagar</span><strong className="due-amount">{money(due)}</strong></div>
              <p className="muted">La nueva prenda cuesta más que la devuelta.</p>
            </div>
            <div className="field"><span>Método de pago</span>
              <div className="pay-methods pay-groups">
                {groups.map((g) => (
                  <button key={g.kind} type="button" className={sel.group === g.kind ? 'pay-chip on' : 'pay-chip'} onClick={() => selectGroup(g.kind)}>{PAY_GROUP_LABELS[g.kind]}</button>
                ))}
              </div>
              {sel.group === 'card' && cards.length > 0 && (
                <div className="pay-methods pay-providers">
                  {cards.map((m) => (
                    <button key={m.id} type="button" className={methodId === m.id ? 'pay-chip pay-chip-sub on' : 'pay-chip pay-chip-sub'} onClick={() => setMethodId(m.id)}>{m.name}</button>
                  ))}
                </div>
              )}
            </div>
            <Button onClick={() => send([{ method_id: methodId || cashMethod.id, amount: due }])} busy={busy} disabled={!navigator.onLine}>Cobrar {money(due)} y registrar cambio</Button>
          </div>
        )}
      </div>
      <p className="fine">Mismo precio: sin cobro. Más cara: se cobra solo la diferencia. Más barata: no se devuelve dinero por la diferencia. Se descuenta la prenda nueva y se reintegra la original.</p>
    </div>
  )
}
