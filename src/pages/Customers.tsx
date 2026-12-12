import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { fetchAll, norm } from '../lib/fetchAll'
import { errText } from '../lib/errors'
import { dateTime, money } from '../lib/money'
import CreditModal from '../credits/CreditModal'
import Ticket from '../pos/Ticket'
import { Button, Field, Icon, Modal, useUi, EmptyState } from '../ui/ui'

interface Cust { id: string; name: string; phone: string; notes: string; is_active: boolean }
interface CreditRow { id: string; customer_id: string; original_amount: number; balance: number; status: 'open' | 'paid'; created_at: string }

export default function Customers() {
  const { branch, isOwner } = useAuth()
  const { err } = useUi()
  const [list, setList] = useState<Cust[]>([])
  const [owed, setOwed] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [inactive, setInactive] = useState(false)
  const [owedOnly, setOwedOnly] = useState(false)
  const [editing, setEditing] = useState<string | 'new' | null>(null)

  const load = useCallback(async () => {
    if (!branch) return
    try {
      const [c, k] = await Promise.all([
        fetchAll<Cust>((a, b) => supabase.from('customers').select('id,name,phone,notes,is_active').eq('branch_id', branch.id).order('name').order('id').range(a, b)),
        fetchAll<{ customer_id: string; balance: number }>((a, b) => supabase.from('credits').select('customer_id,balance').eq('branch_id', branch.id).eq('status', 'open').order('id').range(a, b)),
      ])
      setList(c)
      const m: Record<string, number> = {}
      for (const r of k) m[r.customer_id] = (m[r.customer_id] ?? 0) + Number(r.balance)
      setOwed(m)
    } catch (e) { err(errText(e)) } finally { setLoading(false) }
  }, [branch, err])
  useEffect(() => { void load() }, [load])

  const shown = useMemo(() => {
    const t = norm(q)
    return list.filter((c) => (inactive || c.is_active) && (!owedOnly || (owed[c.id] ?? 0) > 0) && (!t || norm(c.name).includes(t) || c.phone.includes(t)))
  }, [list, q, inactive, owed, owedOnly])
  const owedCount = useMemo(() => list.filter((c) => (owed[c.id] ?? 0) > 0).length, [list, owed])

  if (!branch) return null
  return (
    <div className="stack-lg">
      <h1>Clientes · {branch.name}</h1>
      <div className="input-icon search-box">
        <Icon name="search" size={20} />
        <input placeholder="Buscar por nombre o teléfono" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar cliente por nombre o teléfono" />
        {q !== '' && <button type="button" className="icon-btn" aria-label="Limpiar búsqueda" onClick={() => setQ('')}><Icon name="x" size={18} /></button>}
      </div>
      <div className="row">
        <Button onClick={() => setEditing('new')}>+ Nuevo cliente</Button>
        <div className="cat-chips">
          {isOwner && <button type="button" className={!inactive ? 'cat-chip on' : 'cat-chip'} onClick={() => setInactive(false)}>Activos</button>}
          {isOwner && <button type="button" className={inactive ? 'cat-chip on' : 'cat-chip'} onClick={() => setInactive(true)}>Ver inactivos</button>}
          <button type="button" className={owedOnly ? 'cat-chip on' : 'cat-chip'} onClick={() => setOwedOnly(!owedOnly)}>Con saldo pendiente{owedCount > 0 && <span className="chip-count">{owedCount}</span>}</button>
        </div>
      </div>
      {loading ? (
        <div className="grid" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
          ))}
        </div>
      ) : shown.length === 0 ? (
        <EmptyState icon="users"><p>{list.length === 0 ? 'Todavía no hay clientes en esta sucursal.' : 'Sin resultados.'}</p></EmptyState>
      ) : (
        <div className="grid">
          {shown.map((c) => (
            <button key={c.id} className="card card-btn cust-card" onClick={() => setEditing(c.id)}>
              <div className="row between">
                <span className="grow"><strong>{c.name}</strong><br /><small className="muted">{c.phone || 'Sin teléfono'}</small></span>
                <span className="cust-balance">
                  {!c.is_active && <span className="badge">Inactivo</span>}
                  {(owed[c.id] ?? 0) > 0
                    ? <small className="amt-warn" style={{ fontWeight: 700 }}>Debe {money(owed[c.id])}</small>
                    : <small className="amt-ok" style={{ fontWeight: 700 }}>Sin adeudo</small>}
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
      {editing && <CustomerModal id={editing === 'new' ? null : editing} list={list} onClose={() => setEditing(null)} reload={load} />}
    </div>
  )
}

function CustomerModal({ id, list, onClose, reload }: { id: string | null; list: Cust[]; onClose: () => void; reload: () => Promise<void> }) {
  const { business, branch, isOwner } = useAuth()
  const { err, ok, confirm } = useUi()
  const [currentId, setCurrentId] = useState(id)
  const cust = list.find((c) => c.id === currentId) ?? null
  const [name, setName] = useState(cust?.name ?? '')
  const [phone, setPhone] = useState(cust?.phone ?? '')
  const [notes, setNotes] = useState(cust?.notes ?? '')
  const [active, setActive] = useState(cust?.is_active ?? true)
  const [busy, setBusy] = useState(false)
  const [credits, setCredits] = useState<CreditRow[]>([])
  const [sales, setSales] = useState<{ id: string; ticket_no: number; total: number; created_at: string }[]>([])
  const [openCredit, setOpenCredit] = useState<string | null>(null)
  const [ticket, setTicket] = useState<string | null>(null)
  const canEdit = !currentId || isOwner

  const loadHistory = useCallback(async () => {
    if (!currentId) return
    const [c, s] = await Promise.all([
      supabase.from('credits').select('id,customer_id,original_amount,balance,status,created_at').eq('customer_id', currentId).order('created_at', { ascending: false }),
      supabase.from('sales').select('id,ticket_no,total,created_at').eq('customer_id', currentId).order('created_at', { ascending: false }).limit(20),
    ])
    if (c.error || s.error) return err(errText(c.error ?? s.error))
    setCredits(c.data as CreditRow[]); setSales(s.data as typeof sales)
  }, [currentId, err])
  useEffect(() => { void loadHistory() }, [loadHistory])

  const save = async () => {
    if (!business || !branch) return
    if (!name.trim()) return err('Escribe el nombre del cliente')
    setBusy(true)
    try {
      if (currentId) {
        const { error } = await supabase.from('customers').update({ name: name.trim(), phone: phone.trim(), notes: notes.trim(), is_active: active }).eq('id', currentId)
        if (error) throw error
        ok('Cliente actualizado')
      } else {
        const { data, error } = await supabase.from('customers').insert({ business_id: business.id, branch_id: branch.id, name: name.trim(), phone: phone.trim(), notes: notes.trim() }).select('id').single()
        if (error) throw error
        setCurrentId((data as { id: string }).id)
        ok('Cliente creado')
      }
      await reload()
    } catch (e) { err(errText(e)) } finally { setBusy(false) }
  }

  /** AUD-44: eliminar el cliente (solo el dueño, solo sin ventas ni créditos). */
  const deleteCustomer = async () => {
    if (!business || !currentId) return
    if (!(await confirm(`¿Eliminar al cliente «${name.trim() || 'este cliente'}» para siempre? Solo se puede si no tiene ventas ni créditos. No se puede deshacer.`, { confirmText: 'Eliminar', danger: true }))) return
    setBusy(true)
    const { error } = await supabase.rpc('delete_customer', { p_business: business.id, p_customer: currentId })
    setBusy(false)
    if (error) return err(errText(error))
    ok('Cliente eliminado'); await reload(); onClose()
  }

  const owes = credits.filter((c) => c.status === 'open').reduce((s, c) => s + Number(c.balance), 0)
  return (
    <Modal title={currentId ? 'Cliente' : 'Nuevo cliente'} onClose={onClose} headerAction={currentId && isOwner ? (
      <span className="head-switch">
        <span className="head-switch-label">{active ? 'Activo' : 'Inactivo'}</span>
        <button type="button" role="switch" aria-checked={active} aria-label="Cliente activo" className={active ? 'switch on' : 'switch'} onClick={() => setActive(!active)}>
          <span className="switch-knob" />
        </button>
      </span>
    ) : undefined}>
      <div className="stack-lg">
        <div className="stack">
          <div className="row row-2">
            <Field label="Nombre"><input maxLength={120} value={name} disabled={!canEdit} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Teléfono"><input inputMode="tel" maxLength={30} value={phone} disabled={!canEdit} onChange={(e) => setPhone(e.target.value)} /></Field>
          </div>
          <Field label="Notas"><input maxLength={300} value={notes} disabled={!canEdit} onChange={(e) => setNotes(e.target.value)} /></Field>
          {!canEdit && <p className="muted">Solo el dueño puede modificar los datos de un cliente.</p>}
        </div>

        {currentId && (
          <>
            <div className="sum-box"><div className="sum-row"><span>Saldo pendiente</span><strong className={owes > 0 ? 'amt-warn' : 'amt-ok'}>{money(owes)}</strong></div></div>
            <section className="stack">
              <h3>Créditos</h3>
              {credits.length === 0 && <p className="muted">Sin créditos.</p>}
              {credits.map((c) => (
                <button key={c.id} className="assign card-btn" style={{ textAlign: 'left' }} onClick={() => setOpenCredit(c.id)}>
                  <div className="row between"><strong>{money(c.balance)} de {money(c.original_amount)}</strong><span className={c.status === 'paid' ? 'badge on' : 'badge warn'}>{c.status === 'paid' ? 'Liquidado' : 'Pendiente'}</span></div>
                  <small className="muted">{dateTime(c.created_at)}</small>
                </button>
              ))}
            </section>
            <section className="stack">
              <h3>Compras recientes</h3>
              {sales.length === 0 && <p className="muted">Sin compras registradas por ti.</p>}
              {sales.map((s) => (
                <button key={s.id} className="assign card-btn row between" onClick={() => setTicket(s.id)}>
                  <span>Venta #{s.ticket_no} · {dateTime(s.created_at)}</span><strong>{money(s.total)}</strong>
                </button>
              ))}
            </section>
          </>
        )}
      </div>
      {canEdit && (
        <div className="modal-foot">
          <Button onClick={save} busy={busy}>{currentId ? 'Guardar cambios' : 'Crear cliente'}</Button>
          {isOwner && currentId && <button type="button" className="link danger-link" onClick={() => void deleteCustomer()}>Eliminar cliente</button>}
        </div>
      )}
      {openCredit && <CreditModal creditId={openCredit} customerName={name} onClose={() => setOpenCredit(null)} onChanged={() => { void loadHistory(); void reload() }} />}
      {ticket && <Ticket saleId={ticket} customerName={name} onClose={() => setTicket(null)} />}
    </Modal>
  )
}
