import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money, parseMoney } from '../lib/money'
import { cardMethods, cardProviders, methodSelection, PAY_GROUP_LABELS, payGroups, type PayGroupKind } from '../lib/payGroups'
import Ticket from '../pos/Ticket'
import { Button, Field, Modal, useUi } from '../ui/ui'

interface Credit { id: string; sale_id: string; original_amount: number; balance: number; status: 'open' | 'paid'; created_at: string }
interface Pay { id: string; amount: number; balance_before: number; balance_after: number; payment_method_id: string; cashier_id: string; created_at: string }
interface Method { id: string; name: string; kind: 'cash' | 'card' | 'transfer' | 'other' }

/** Detalle de un crédito: historial de abonos y registro de nuevos abonos (el servidor valida permiso, caja y saldo). */
export default function CreditModal({ creditId, customerName, onClose, onChanged }: {
  creditId: string; customerName: string; onClose: () => void; onChanged: () => void
}) {
  const { business, branch, profile, canCollectPayments } = useAuth()
  const { err, ok } = useUi()
  const [credit, setCredit] = useState<Credit | null>(null)
  const [pays, setPays] = useState<Pay[]>([])
  const [methods, setMethods] = useState<Method[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [ticketNo, setTicketNo] = useState<number | null>(null)
  const [showSale, setShowSale] = useState(false)
  const [amount, setAmount] = useState('')
  const [methodId, setMethodId] = useState('')
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<string | null>(null)
  const key = useRef(crypto.randomUUID()) // un reintento tras un corte de internet no duplica el abono

  const load = useCallback(async () => {
    if (!business || !branch || !profile) return
    try {
      const c = await supabase.from('credits').select('id,sale_id,original_amount,balance,status,created_at').eq('id', creditId).single()
      if (c.error) throw c.error
      const cr = c.data as Credit
      const [p, m, s, sale] = await Promise.all([
        supabase.from('credit_payments').select('id,amount,balance_before,balance_after,payment_method_id,cashier_id,created_at').eq('credit_id', creditId).order('created_at'),
        supabase.from('payment_methods').select('id,name,kind').eq('business_id', business.id).eq('is_active', true).order('name'),
        supabase.from('cash_sessions').select('id').eq('branch_id', branch.id).eq('cashier_id', profile.id).eq('status', 'open').maybeSingle(),
        supabase.from('sales').select('ticket_no').eq('id', cr.sale_id).maybeSingle(), // solo visible si la venta es del usuario o es dueño
      ])
      if (p.error) throw p.error
      if (m.error) throw m.error
      setCredit(cr); setPays(p.data as Pay[])
      const ms = m.data as Method[]
      setMethods(ms); setMethodId((cur) => cur || (ms.find((x) => x.kind === 'cash') ?? ms[0])?.id || '')
      setSessionId((s.data as { id: string } | null)?.id ?? null)
      setTicketNo((sale.data as { ticket_no: number } | null)?.ticket_no ?? null)
      // AUD-77: solo se traen los nombres de los cajeros que aparecen en
      // los abonos, no todos los perfiles.
      const ids = [...new Set((p.data as Pay[]).map((x) => x.cashier_id))]
      if (ids.length > 0) {
        const pr = await supabase.from('profiles').select('id,full_name,display_name').in('id', ids)
        if (!pr.error) setNames(Object.fromEntries(((pr.data ?? []) as { id: string; full_name: string; display_name: string | null }[]).map((x) => [x.id, x.display_name?.trim() || x.full_name])))
      }
    } catch (e) { err(errText(e)) }
  }, [creditId, business, branch, profile, err])
  useEffect(() => { void load() }, [load])

  const submit = async () => {
    if (!credit) return
    const n = parseMoney(amount)
    if (Number.isNaN(n) || n <= 0) return err('Escribe el importe del abono')
    if (n > credit.balance) return err(`El abono no puede ser mayor al saldo (${money(credit.balance)})`)
    if (!sessionId || !methodId) return err('Necesitas una caja abierta y un método de pago')
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('register_credit_payment', { p_credit: credit.id, p_amount: n, p_method: methodId, p_session: sessionId, p_key: key.current })
      if (error) throw error
      key.current = crypto.randomUUID()
      setAmount(''); ok('Abono registrado'); setReceipt(data as string)
      await load(); onChanged()
    } catch (e) { err(errText(e)) } finally { setBusy(false) }
  }

  const methodName = (id: string) => methods.find((m) => m.id === id)?.name ?? ''
  const paidRow = receipt ? pays.find((p) => p.id === receipt) : null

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

  return (
    <Modal title={`Crédito · ${customerName}`} onClose={onClose}>
      {!credit ? <p className="muted">Cargando…</p> : (
        <div className="stack-lg">
          <div className="card">
            <div className="row between"><span className="muted">{ticketNo ? `Venta #${ticketNo}` : 'Venta a crédito'} · {dateTime(credit.created_at)}</span>
              <span className={credit.status === 'paid' ? 'badge on' : 'badge'}>{credit.status === 'paid' ? 'Liquidado' : 'Pendiente'}</span></div>
            <div className="trow"><span>Crédito original</span><strong>{money(credit.original_amount)}</strong></div>
            <div className="trow total"><span>Saldo</span><span>{money(credit.balance)}</span></div>
            {ticketNo && <button className="link" onClick={() => setShowSale(true)}>Ver ticket de la venta</button>}
          </div>

          {credit.status === 'open' && (
            canCollectPayments ? (
              sessionId ? (
                <section className="stack">
                  <h3>Registrar abono</h3>
                  <Field label="Importe"><input inputMode="decimal" placeholder={String(credit.balance)} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
                  <button className="link" onClick={() => setAmount(String(credit.balance))}>Liquidar todo ({money(credit.balance)})</button>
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
                  <Button onClick={submit} busy={busy}>Registrar abono</Button>
                </section>
              ) : (
                <div className="alert alert-warn">Para registrar abonos necesitas una caja abierta. <Link className="link" to="/caja" onClick={onClose}>Ir a Caja</Link></div>
              )
            ) : <div className="alert alert-warn">No tienes autorización para registrar abonos. Pídesela al dueño.</div>
          )}

          <section className="stack">
            <h3>Abonos</h3>
            {pays.length === 0 && <p className="muted">Todavía no hay abonos.</p>}
            {pays.map((p) => (
              <div key={p.id} className="assign">
                <div className="row between"><strong>{money(p.amount)}</strong><span className="muted">{dateTime(p.created_at)}</span></div>
                <small className="muted">{methodName(p.payment_method_id)} · saldo {money(p.balance_before)} → {money(p.balance_after)}{names[p.cashier_id] ? ` · ${names[p.cashier_id]}` : ''}</small>
              </div>
            ))}
          </section>
        </div>
      )}
      {showSale && credit && <Ticket saleId={credit.sale_id} customerName={customerName} onClose={() => setShowSale(false)} />}
      {paidRow && credit && (
        <Modal title="Comprobante de abono" onClose={() => setReceipt(null)}>
          <div className="stack">
            <div className="ticket">
              <div className="t-center"><strong>{business?.name}</strong><br />{branch?.name}</div>
              <div className="t-line" />
              <div className="t-row"><span>Abono</span><span>{dateTime(paidRow.created_at)}</span></div>
              <div className="t-sub">Cliente: {customerName}{ticketNo ? ` · Venta #${ticketNo}` : ''}</div>
              <div className="t-line" />
              <div className="t-row"><span>Saldo anterior</span><span>{money(paidRow.balance_before)}</span></div>
              <div className="t-row t-total"><span>Abono ({methodName(paidRow.payment_method_id)})</span><span>{money(paidRow.amount)}</span></div>
              <div className="t-row t-total"><span>Saldo actual</span><span>{money(paidRow.balance_after)}</span></div>
              <div className="t-line" />
              <div className="t-center t-sub">Atendió: {names[paidRow.cashier_id] ?? (profile?.display_name?.trim() || profile?.full_name || 'Sin nombre')}</div>
            </div>
            <div className="row no-print"><Button variant="ghost" onClick={() => window.print()}>Imprimir</Button><Button onClick={() => setReceipt(null)}>Listo</Button></div>
          </div>
        </Modal>
      )}
    </Modal>
  )
}
