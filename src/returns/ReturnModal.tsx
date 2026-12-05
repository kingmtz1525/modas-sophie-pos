import { useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money } from '../lib/money'
import { cardMethods, cardProviders, methodSelection, PAY_GROUP_LABELS, payGroups, type PayGroupKind } from '../lib/payGroups'
import { Button, Field, Modal, PickerField, useUi } from '../ui/ui'

interface Item { id: string; description: string; quantity: number; line_total: number }
interface Method { id: string; name: string; kind: 'cash' | 'card' | 'transfer' | 'other' }
interface Sess { id: string; cashier_id: string; opened_at: string }

/** Devolución parcial o cancelación de una venta (solo dueño). El servidor calcula el reembolso y nunca modifica la venta original. */
export default function ReturnModal({ saleId, ticketNo, onClose, onDone }: { saleId: string; ticketNo: number; onClose: () => void; onDone: () => void }) {
  const { business, branch, profile } = useAuth()
  const { err, ok } = useUi()
  const [items, setItems] = useState<Item[]>([])
  const [used, setUsed] = useState<Record<string, number>>({}) // unidades ya devueltas o cambiadas por línea
  const [qty, setQty] = useState<Record<string, number>>({})
  const [methods, setMethods] = useState<Method[]>([])
  const [methodId, setMethodId] = useState('')
  const [sessions, setSessions] = useState<Sess[]>([])
  const [sessionId, setSessionId] = useState('')
  const [reason, setReason] = useState('')
  const [full, setFull] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const key = useRef(crypto.randomUUID()) // un reintento tras un corte de internet no repite la devolución

  useEffect(() => {
    if (!business || !branch) return
    void (async () => {
      try {
        const [i, m, s] = await Promise.all([
          supabase.from('sale_items').select('id,description,quantity,line_total').eq('sale_id', saleId).order('id'),
          supabase.from('payment_methods').select('id,name,kind').eq('business_id', business.id).eq('is_active', true).order('name'),
          supabase.from('cash_sessions').select('id,cashier_id,opened_at').eq('branch_id', branch.id).eq('status', 'open'),
        ])
        for (const r of [i, m, s]) if (r.error) throw r.error
        const its = i.data as Item[]
        const ids = its.map((x) => x.id)
        const [ri, ex] = await Promise.all([
          supabase.from('sale_return_items').select('sale_item_id,quantity').in('sale_item_id', ids),
          supabase.from('sale_exchanges').select('sale_item_id').in('sale_item_id', ids),
        ])
        if (ri.error) throw ri.error
        if (ex.error) throw ex.error
        const u: Record<string, number> = {}
        for (const r of ri.data as { sale_item_id: string; quantity: number }[]) u[r.sale_item_id] = (u[r.sale_item_id] ?? 0) + r.quantity
        for (const r of ex.data as { sale_item_id: string }[]) u[r.sale_item_id] = (u[r.sale_item_id] ?? 0) + 1
        setItems(its); setUsed(u)
        const ms = m.data as Method[]
        setMethods(ms); setMethodId((ms.find((x) => x.kind === 'cash') ?? ms[0])?.id ?? '')
        const ss = s.data as Sess[]
        // AUD-40: la devolución se registra en la caja de quien la hace (la
        // propia, si está abierta), no en la primera abierta de la sucursal.
        setSessions(ss); setSessionId((ss.find((x) => x.cashier_id === profile?.id) ?? ss[0])?.id ?? '')
      } catch (e) { err(errText(e)) } finally { setLoading(false) }
    })()
  }, [saleId, business, branch, err, profile?.id])

  const left = (it: Item) => Math.max(0, it.quantity - (used[it.id] ?? 0))
  const chosen = useMemo(() => items.filter((it) => (full ? left(it) : qty[it.id] ?? 0) > 0), [items, qty, full, used]) // eslint-disable-line react-hooks/exhaustive-deps
  const anyLeft = items.some((it) => left(it) > 0)

  // Selector agrupado como Cobrar: grupos en una línea (Efectivo / Tarjeta /
  // Transferencia) y sub-fila con TODOS los métodos de tarjeta al tocar Tarjeta.
  const groups = useMemo(() => payGroups(methods), [methods])
  const cards = useMemo(() => cardMethods(methods), [methods])
  const sel = methodSelection(methodId, methods)
  const selectGroup = (kind: PayGroupKind) => {
    const m = kind === 'card'
      ? (cardProviders(methods)[0] ?? cards[0])
      : groups.find((g) => g.kind === kind)?.methods[0]
    if (m) setMethodId(m.id)
  }

  const submit = async () => {
    if (reason.trim().length < 3) return err('Escribe el motivo (mínimo 3 letras)')
    if (chosen.length === 0) return err('Elige al menos un artículo')
    setBusy(true)
    try {
      const common = { p_sale: saleId, p_reason: reason.trim(), p_refund_method: methodId || null, p_session: sessionId || null, p_key: key.current }
      const { data, error } = full
        ? await supabase.rpc('cancel_sale', common)
        : await supabase.rpc('return_sale', { ...common, p_items: chosen.map((it) => ({ sale_item_id: it.id, quantity: qty[it.id] })) })
      if (error) throw error
      const r = await supabase.from('sale_returns').select('total_value,credit_reduction,refund_amount').eq('id', data as string).single()
      const d = r.data as { total_value: number; credit_reduction: number; refund_amount: number } | null
      ok(d ? `Registrado: valor ${money(d.total_value)} · reduce deuda ${money(d.credit_reduction)} · reembolso ${money(d.refund_amount)}` : 'Registrado')
      onDone(); onClose()
    } catch (e) { err(errText(e)); setBusy(false) }
  }

  return (
    <Modal title={`Devolución · Ticket #${ticketNo}`} onClose={onClose}>
      {loading ? <p className="muted">Cargando…</p> : !anyLeft ? <p>Esta venta ya no tiene artículos disponibles para devolver (ya se devolvieron o cambiaron).</p> : (
        <div className="stack">
          <label className="check"><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} /> Cancelar la venta completa (todo lo que quede disponible)</label>
          {items.map((it) => {
            const l = left(it)
            return (
              <div key={it.id} className="assign row between">
                <span><strong>{it.description}</strong><br /><small className="muted">Vendidas {it.quantity} · disponibles {l} · {money(it.line_total)}</small></span>
                {l > 0 && !full && (
                  <div className="stepper">
                    <button onClick={() => setQty({ ...qty, [it.id]: Math.max(0, (qty[it.id] ?? 0) - 1) })} aria-label="Menos">−</button>
                    <input readOnly value={qty[it.id] ?? 0} aria-label="Cantidad a devolver" />
                    <button onClick={() => setQty({ ...qty, [it.id]: Math.min(l, (qty[it.id] ?? 0) + 1) })} aria-label="Más">+</button>
                  </div>
                )}
              </div>
            )
          })}
          <Field label="Motivo (obligatorio)"><input maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <div className="field"><span>Reembolso por</span>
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
          <PickerField label="Caja de donde sale" value={sessionId} onChange={setSessionId} placeholder="Elige caja…" options={
            sessions.length === 0
              ? [{ value: '', label: 'Sin caja abierta' }]
              : sessions.map((s) => ({ value: s.id, label: `Caja abierta ${dateTime(s.opened_at)}` }))
          } />
          <p className="muted">Primero se descuenta del saldo de crédito pendiente del cliente; el resto se devuelve con el método elegido. Las existencias se reintegran. La venta original no se modifica.</p>
          <Button variant="danger" onClick={submit} busy={busy}>{full ? 'Cancelar venta' : 'Registrar devolución'}</Button>
        </div>
      )}
    </Modal>
  )
}
