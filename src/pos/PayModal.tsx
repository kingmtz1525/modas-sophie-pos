import { useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { money, round2 } from '../lib/money'
import { Button, Field, Modal, useUi } from '../ui/ui'
import type { Customer, PayMethod } from '../types'

export interface CartLine { id: string; variantId: string | null; description: string; unitPrice: number; qty: number; discount: number }
export interface Cart { lines: CartLine[]; customerId: string | null; note: string; discount: number; key: string }

interface Props {
  cart: Cart; total: number; methods: PayMethod[]; customers: Customer[]; sessionId: string; initialMethodId?: string
  onCustomer: (id: string | null) => void; onNewCustomer: (c: Customer) => void
  onClose: () => void; onDone: (saleId: string) => void
}

export default function PayModal({ cart, total, methods, customers, sessionId, initialMethodId, onCustomer, onNewCustomer, onClose, onDone }: Props) {
  const { business, branch } = useAuth()
  const { err } = useUi()
  const [rows, setRows] = useState<{ methodId: string; amount: string }[]>(() => (
    initialMethodId ? [{ methodId: initialMethodId, amount: total.toFixed(2) }] : []
  ))
  const [received, setReceived] = useState('')
  const [busy, setBusy] = useState(false)
  const [newName, setNewName] = useState('')
  const [newPhone, setNewPhone] = useState('')
  const [adding, setAdding] = useState(false)
  const [cq, setCq] = useState('')

  const paid = round2(rows.reduce((s, r) => s + (Number(r.amount) || 0), 0))
  const credit = round2(total - paid)
  const cashPaid = round2(rows.filter((r) => methods.find((m) => m.id === r.methodId)?.kind === 'cash').reduce((s, r) => s + (Number(r.amount) || 0), 0))
  const change = received !== '' && cashPaid > 0 ? round2(Number(received) - cashPaid) : null
  const shownCustomers = useMemo(() => {
    const t = cq.trim().toLowerCase()
    return customers.filter((c) => !t || c.name.toLowerCase().includes(t) || c.phone.includes(t)).slice(0, 6)
  }, [customers, cq])

  const payAll = (m: PayMethod) => setRows([{ methodId: m.id, amount: total.toFixed(2) }])
  const setRow = (i: number, patch: Partial<{ methodId: string; amount: string }>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  const addCustomer = async () => {
    if (!business || !branch || newName.trim().length < 1) return
    setBusy(true)
    const { data, error } = await supabase.from('customers').insert({ business_id: business.id, branch_id: branch.id, name: newName.trim(), phone: newPhone.trim() }).select('id,name,phone').single()
    setBusy(false)
    if (error) return err(errText(error))
    onNewCustomer(data as Customer); onCustomer((data as Customer).id)
    setAdding(false); setNewName(''); setNewPhone('')
  }

  const submit = async () => {
    if (!branch) return
    if (paid > total) return err('El pago es mayor al total')
    if (credit > 0 && !cart.customerId) return err('Elige un cliente para dejar saldo a crédito')
    setBusy(true)
    const items = cart.lines.map((l) => (l.variantId
      ? { variant_id: l.variantId, quantity: l.qty, discount: l.discount }
      : { description: l.description, quantity: l.qty, unit_price: l.unitPrice, discount: l.discount }))
    const payments = rows.filter((r) => Number(r.amount) > 0).map((r) => ({ method_id: r.methodId, amount: Number(r.amount) }))
    // La clave del carrito evita ventas duplicadas si hay reintentos o cortes de internet
    const { data, error } = await supabase.rpc('create_sale', {
      p_branch: branch.id, p_session: sessionId, p_items: items, p_payments: payments,
      p_customer: cart.customerId, p_discount: cart.discount, p_note: cart.note, p_key: cart.key,
    })
    setBusy(false)
    if (error) return err(errText(error))
    onDone(data as string)
  }

  const customer = customers.find((c) => c.id === cart.customerId)
  return (
    <Modal title="Cobrar" onClose={onClose}>
      <div className="stack-lg">
        <div className="total-box pay-total"><span>Total a cobrar</span><strong>{money(total)}</strong></div>
        <section className="stack">
          <h3>Forma de pago</h3>
          <div className="pay-methods">{methods.map((m) => (
            <button key={m.id} type="button" className={rows.some((r) => r.methodId === m.id) ? 'pay-chip on' : 'pay-chip'} onClick={() => payAll(m)}>Todo en {m.name}</button>
          ))}</div>
          {rows.length === 0 && <p className="muted">Toca una forma de pago para cubrir el total, o deja el saldo a crédito eligiendo un cliente abajo.</p>}
          {rows.map((r, i) => (
            <div key={i} className="row">
              <select value={r.methodId} onChange={(e) => setRow(i, { methodId: e.target.value })}>
                {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
              <input inputMode="decimal" value={r.amount} onChange={(e) => setRow(i, { amount: e.target.value.replace(/[^0-9.]/g, '') })} aria-label="Importe" />
              <button className="link" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>Quitar</button>
            </div>
          ))}
          {methods.length > 0 && (
            <button className="link" onClick={() => setRows((r) => [...r, { methodId: methods[0].id, amount: Math.max(0, credit).toFixed(2) }])}>+ Agregar otro pago (pago combinado)</button>
          )}
          {cashPaid > 0 && (
            <Field label="Efectivo recibido (opcional)" hint={change !== null ? (change >= 0 ? `Cambio a entregar: ${money(change)}` : `Faltan ${money(-change)}`) : undefined}>
              <input inputMode="decimal" value={received} onChange={(e) => setReceived(e.target.value.replace(/[^0-9.]/g, ''))} />
            </Field>
          )}
        </section>

        {credit > 0 && (
          <section className="stack">
            <div className="alert alert-warn"><strong>Quedan {money(credit)} a crédito.</strong> Elige al cliente que debe este saldo.</div>
            {customer ? (
              <div className="row between"><span>Cliente: <strong>{customer.name}</strong></span><button className="link" onClick={() => onCustomer(null)}>Cambiar</button></div>
            ) : adding ? (
              <div className="stack">
                <Field label="Nombre del cliente"><input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={120} /></Field>
                <Field label="Teléfono (opcional)"><input inputMode="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} maxLength={30} /></Field>
                <div className="row"><Button variant="ghost" onClick={() => setAdding(false)}>Cancelar</Button><Button busy={busy} disabled={!newName.trim()} onClick={addCustomer}>Guardar cliente</Button></div>
              </div>
            ) : (
              <div className="stack">
                <input className="search" placeholder="Buscar cliente por nombre o teléfono" value={cq} onChange={(e) => setCq(e.target.value)} />
                {shownCustomers.map((c) => <button key={c.id} className="pick" onClick={() => onCustomer(c.id)}>{c.name}<small className="muted">{c.phone}</small></button>)}
                <button className="link" onClick={() => setAdding(true)}>+ Cliente nuevo</button>
              </div>
            )}
          </section>
        )}

        <div className="modal-foot">
          <p className="fine">{credit > 0 ? `${money(paid)} cobrado · ${money(credit)} a crédito` : `${money(total)} cobrado`}</p>
          <Button busy={busy} disabled={!navigator.onLine || (paid <= 0 && credit <= 0) || paid > total} onClick={submit}>
            Confirmar y Cobrar
          </Button>
        </div>
      </div>
    </Modal>
  )
}
