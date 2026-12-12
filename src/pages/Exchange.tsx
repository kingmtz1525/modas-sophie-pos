import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money, round2 } from '../lib/money'
import { grossUpSurcharge, methodFee } from '../lib/fees'
import { exchangeWindowExpired } from '../lib/dates'
import { PayMethodGroups } from '../pos/PayMethodPicker'
import { norm } from '../lib/fetchAll'
import { usePosData, type VariantRow } from '../pos/data'
import { Button, Field, Icon, useUi, SwitchToggle, EmptyState } from '../ui/ui'

function Pick({ step, label, rows, stock, value, onPick, forbidOut }: {
  step: number; label: string; rows: VariantRow[]; stock: Record<string, number>; value: VariantRow | null; onPick: (v: VariantRow | null) => void; forbidOut?: boolean
}) {
  const [q, setQ] = useState('')
  const hits = useMemo(() => {
    // AUD-57: búsqueda sin acentos, como en Venta.
    const terms = norm(q).split(/\s+/).filter(Boolean)
    return terms.length ? rows.filter((r) => terms.every((t) => r.haystack.includes(t))).slice(0, 8) : []
  }, [q, rows])
  if (value) return (
    <div className="stack"><h2><span className="step-n">{step}</span> {label}</h2>
      <div className="assign row between exchange-picked"><span className="exchange-picked-info">{value.label}<br /><small className="muted">{value.sku ? `${value.sku} · ` : ''}{stock[value.id] ?? 0} disp.</small></span>
        <strong className="pick-price">{money(value.sale_price)}</strong>
        <button className="link" onClick={() => { onPick(null); setQ('') }}>Cambiar</button></div></div>
  )
  return (
    <div className="stack"><h2><span className="step-n">{step}</span> {label}</h2>
      <div className="input-icon search-box">
        <Icon name="search" size={20} />
        <input placeholder="Buscar por nombre, SKU, talla o color" value={q} onChange={(e) => setQ(e.target.value)} aria-label={label} />
        {q !== '' && <button type="button" className="icon-btn" aria-label="Limpiar búsqueda" onClick={() => setQ('')}><Icon name="x" size={18} /></button>}
      </div>
      {q.trim() !== '' && hits.length === 0 && <EmptyState icon="search"><p>Sin resultados para “{q.trim()}”.</p></EmptyState>}
      {hits.map((r) => {
        // AUD-57: la prenda nueva sin existencias no se puede elegir. La
        // prenda devuelta puede tener 0 existencias y sí debe poder elegirse,
        // por eso el bloqueo solo aplica con forbidOut (paso 3).
        const out = forbidOut && (stock[r.id] ?? 0) <= 0
        return (
          <button key={r.id} className="assign card-btn row exchange-hit" disabled={out} onClick={() => onPick(r)}>
            <span className="exchange-hit-info">{r.label}<br /><small className="muted">{r.sku ? `${r.sku} · ` : ''}{stock[r.id] ?? 0} disp.</small></span>
            <strong className="pick-price">{money(r.sale_price)}</strong>
          </button>
        )
      })}
    </div>
  )
}

/** Cambio de prenda por otra talla, color o modelo (solo negocios con cambios habilitados). Una unidad por cambio. */
export default function Exchange() {
  const { business, branch, isOwner } = useAuth()
  const { ok, err } = useUi()
  const { loading, error, rows, stock, methods, session, reload } = usePosData()
  const [ticket, setTicket] = useState('')
  const [orig, setOrig] = useState<VariantRow | null>(null)
  const [next, setNext] = useState<VariantRow | null>(null)
  const [due, setDue] = useState<number | null>(null)
  const [methodId, setMethodId] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  // Recargo por pago con tarjeta de la diferencia: apagado por defecto;
  // el cliente decide si lo paga (mismo patrón que la venta en PayModal).
  const [chargeFee, setChargeFee] = useState(false)
  // Política de 7 días: fecha de la venta original (se consulta al escribir
  // el ticket) y autorización del dueño cuando ya pasó el plazo.
  const [saleDate, setSaleDate] = useState<string | null>(null)
  const [ownerOverride, setOwnerOverride] = useState(false)
  useEffect(() => {
    setOwnerOverride(false)
    const t = Number(ticket)
    if (!branch || !Number.isInteger(t) || t < 1) { setSaleDate(null); return }
    let live = true
    const h = setTimeout(() => {
      void supabase.rpc('exchange_sale_date', { p_branch: branch.id, p_ticket: t })
        .then(({ data }) => { if (live) setSaleDate((data as string | null) ?? null) })
    }, 400)
    return () => { live = false; clearTimeout(h) }
  }, [ticket, branch])
  const expired = saleDate !== null && exchangeWindowExpired(saleDate)
  const blockedByPolicy = expired && !(isOwner && ownerOverride)
  const key = useRef(crypto.randomUUID()) // el reintento tras un corte de internet no repite el cambio

  if (!business || !branch) return null
  if (!business.allow_exchanges) return <EmptyState icon="swap"><p>Los cambios de prendas no están habilitados para este negocio.</p></EmptyState>
  // Esqueleto solo en la primera carga: al recargar tras un cambio el
  // formulario ya visible se queda en pantalla.
  if (loading && rows.length === 0) return (
    <div className="stack" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
      ))}
    </div>
  )
  if (error) return <div className="alert alert-err">{error}</div>
  if (!session) return <div className="alert alert-warn">Para registrar un cambio necesitas una caja abierta. <Link className="link" to="/caja">Ir a Caja</Link></div>

  const cashMethod = methods.find((m) => m.kind === 'cash') ?? methods[0]
  // Resumen previo SOLO VISUAL de la diferencia (next - orig). El cobro real
  // lo calcula el servidor y llega por DETAIL amount_due (AUD-11); este
  // indicador se oculta cuando due !== null para no duplicar el sum-box.
  const previewDiff = orig && next ? round2(next.sale_price - orig.sale_price) : null
  const send = async (payments: { method_id: string; amount: number }[], surcharge = 0) => {
    const t = Number(ticket)
    if (!Number.isInteger(t) || t < 1) return err('Escribe el número de ticket de la venta original')
    if (!orig || !next) return err('Elige la prenda que devuelve el cliente y la prenda nueva')
    setBusy(true)
    try {
      const { data, error: e } = await supabase.rpc('create_exchange', {
        p_branch: branch.id, p_session: session.id, p_ticket: t, p_original_variant: orig.id, p_new_variant: next.id, p_payments: payments, p_key: key.current, p_surcharge: surcharge, p_owner_override: expired && isOwner && ownerOverride,
      })
      if (e) throw e
      setResult((data as { message: string }).message); ok('Cambio registrado')
      setTicket(''); setOrig(null); setNext(null); setDue(null); setChargeFee(false); setOwnerOverride(false); setSaleDate(null); key.current = crypto.randomUUID(); void reload()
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
        <Field label="Número de ticket de la venta original">
          <div className="input-icon">
            <input inputMode="numeric" value={ticket} onChange={(e) => { setTicket(e.target.value); setDue(null) }} aria-label="Número de ticket de la venta original" />
            {ticket !== '' && <button type="button" className="icon-btn" aria-label="Limpiar número de ticket" onClick={() => { setTicket(''); setDue(null) }}><Icon name="x" size={18} /></button>}
          </div>
        </Field>
        {expired && saleDate && (
          <div className="alert alert-warn">
            <p>Pasaron los 7 días para cambiar esta venta (fue el {dateTime(saleDate)}).</p>
            {isOwner ? (
              <SwitchToggle checked={ownerOverride} onChange={setOwnerOverride} label="Autorizar como dueño" />
            ) : (
              <p>Solo el dueño puede autorizar este cambio.</p>
            )}
          </div>
        )}
      </div>
      <div className="card stack">
        <Pick step={2} label="Prenda que devuelve el cliente" rows={rows} stock={stock} value={orig} onPick={(v) => { setOrig(v); setDue(null) }} />
      </div>
      <div className="card stack">
        <Pick step={3} label="Prenda nueva que se lleva" rows={rows} stock={stock} value={next} onPick={(v) => { setNext(v); setDue(null) }} forbidOut />
        {due === null ? (
          <div className="stack">
            {previewDiff !== null && (
              <div className="sum-box diff-preview">
                <div className="sum-row"><span>{previewDiff > 0 ? 'Cobrar diferencia' : previewDiff < 0 ? 'Sin devolución de efectivo' : 'Diferencia a cobrar'}</span><strong className={previewDiff < 0 ? 'diff-less' : 'due-amount'}>{previewDiff > 0 ? `+${money(previewDiff)}` : previewDiff < 0 ? `−${money(-previewDiff)}` : money(0)}</strong></div>
                <p className="muted">{previewDiff > 0 ? 'La prenda nueva es más cara.' : previewDiff < 0 ? `Más barata por ${money(-previewDiff)} — no se devuelve dinero.` : 'Mismo precio — sin cobro.'}</p>
              </div>
            )}
            <Button onClick={() => send([])} busy={busy} disabled={!navigator.onLine || blockedByPolicy}>Registrar cambio</Button>
          </div>
        ) : (
          <div className="stack">
            <div className="field"><span>Método de pago</span>
              <PayMethodGroups methods={methods} methodId={methodId || null} onMethod={setMethodId} />
            </div>
            {(() => {
              // Comisión de tarjeta sobre la diferencia: la diferencia de
              // mercancía no cambia; si el cliente acepta, se cobra
              // diferencia + recargo exacto (gross-up).
              const sel = methods.find((m) => m.id === (methodId || cashMethod.id))
              const hasFee = !!sel && sel.fee_percent !== null && sel.fee_percent !== undefined
              const feeIfCharged = hasFee ? grossUpSurcharge(due, sel) : 0
              const feeIfAbsorbed = hasFee ? methodFee(due, sel) : 0
              const surcharge = chargeFee && hasFee ? feeIfCharged : 0
              const charged = round2(due + surcharge)
              return (
                <>
                  <div className="sum-box">
                    <div className="sum-row"><span>Diferencia a pagar</span><strong className="due-amount">{money(due)}</strong></div>
                    {hasFee && <div className="sum-row"><span>Comisión {sel.name}</span><strong>{money(chargeFee ? feeIfCharged : feeIfAbsorbed)}</strong></div>}
                    {hasFee && <div className="sum-row sum-total"><span>Total a cobrar</span><strong>{money(charged)}</strong></div>}
                    <p className="muted">La nueva prenda cuesta más que la devuelta.</p>
                    {hasFee && <>
                      <SwitchToggle checked={chargeFee} onChange={setChargeFee} label="Cobrar la comisión al cliente" />
                      <p className="muted">{chargeFee
                        ? 'El cliente aceptó pagar la comisión: el total a cobrar ya la incluye.'
                        : 'Apagado, la comisión la absorbes tú: recibes la diferencia menos la comisión.'}</p>
                    </>}
                  </div>
                  <Button onClick={() => send([{ method_id: methodId || cashMethod.id, amount: charged }], surcharge)} busy={busy} disabled={!navigator.onLine || blockedByPolicy}>Cobrar {money(charged)} y registrar cambio</Button>
                </>
              )
            })()}
          </div>
        )}
      </div>
      <ul className="exchange-rules">
        <li><span className="rule-badge">Mismo precio</span> sin cobro</li>
        <li><span className="rule-badge">Más cara</span> se cobra solo la diferencia</li>
        <li><span className="rule-badge">Más barata</span> no se devuelve dinero; se descuenta la prenda nueva y se reintegra la original</li>
      </ul>
    </div>
  )
}
