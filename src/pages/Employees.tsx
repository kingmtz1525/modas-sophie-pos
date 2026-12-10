import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { callEmployees } from '../lib/api'
import { errText } from '../lib/errors'
import { Button, Field, Icon, Modal, PickerField, useUi } from '../ui/ui'
import { runOp } from '../lib/run'
import type { Assignment } from '../types'

interface Emp { id: string; full_name: string; is_active: boolean }
interface PinRow { user_id: string; locked_until: string | null; failed_attempts: number; disabled: boolean }
interface Device { id: string; label: string; created_at: string; last_used_at: string | null; revoked_at: string | null }

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' }) : 'Nunca')

function genPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = crypto.getRandomValues(new Uint32Array(14))
  return Array.from(bytes, (n) => chars[n % chars.length]).join('')
}

export default function Employees() {
  const { ok, err } = useUi()
  const [emps, setEmps] = useState<Emp[]>([])
  const [emails, setEmails] = useState<Record<string, string>>({})
  const [assign, setAssign] = useState<Assignment[]>([])
  const [pins, setPins] = useState<Record<string, PinRow>>({})
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [q, setQ] = useState('')
  // AUD-77: los correos se traen paginados de la Edge Function (50 por página).
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState<number | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)

  const load = useCallback(async () => {
    try {
      const [p, a, pn, em] = await Promise.all([
        supabase.from('profiles').select('id,full_name,is_active').eq('is_owner', false).order('full_name'),
        supabase.from('assignments').select('id,user_id,business_id,branch_id,is_active,can_discount,can_collect_payments'),
        supabase.rpc('owner_pin_status'),
        callEmployees<{ users: { id: string; email: string }[]; total: number }>({ action: 'list', page: 1 }),
      ])
      if (p.error) throw p.error
      if (a.error) throw a.error
      if (pn.error) throw pn.error
      setEmps(p.data as Emp[])
      setAssign(a.data as Assignment[])
      setPins(Object.fromEntries((pn.data as PinRow[]).map((r) => [r.user_id, r])))
      setEmails(Object.fromEntries(em.users.map((u) => [u.id, u.email])))
      setPage(1); setTotal(em.total ?? em.users.length)
    } catch (e) { err(errText(e)) } finally { setLoading(false) }
  }, [err])
  useEffect(() => { void load() }, [load])

  const loadMore = async () => {
    const next = page + 1
    setLoadingMore(true)
    try {
      const em = await callEmployees<{ users: { id: string; email: string }[]; total: number }>({ action: 'list', page: next })
      setEmails((cur) => ({ ...cur, ...Object.fromEntries(em.users.map((u) => [u.id, u.email])) }))
      setPage(next); setTotal(em.total ?? em.users.length)
    } catch (e) { err(errText(e)) } finally { setLoadingMore(false) }
  }

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase()
    return emps.filter((e) => !t || e.full_name.toLowerCase().includes(t) || (emails[e.id] ?? '').includes(t))
  }, [emps, emails, q])
  const current = emps.find((e) => e.id === selected) ?? null

  return (
    <div className="stack-lg">
      <h1>Empleados</h1>
      {/* Buscador y botón principal en una sola fila (clase emp-tools: ver CSS
          a agregar; el estilo en línea es el respaldo hasta que se agregue). */}
      <div className="row emp-tools" style={{ flexWrap: 'nowrap' }}>
        <div className="input-icon" style={{ flex: '1 1 0', minWidth: 0 }}>
          <Icon name="search" size={20} />
          <input placeholder="Buscar por nombre o correo" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar empleado por nombre o correo" />
          {q !== '' && <button type="button" className="icon-btn" aria-label="Limpiar búsqueda" onClick={() => setQ('')}><Icon name="x" size={18} /></button>}
        </div>
        <Button onClick={() => setCreating(true)}>+ Nuevo empleado</Button>
      </div>
      {loading ? (
        <div className="stack" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
          ))}
        </div>
      ) : shown.length === 0 ? (
        <div className="card"><p>{emps.length === 0 ? 'Todavía no hay empleados. Crea el primero con “+ Nuevo empleado”.' : 'Sin resultados.'}</p></div>
      ) : (
        <div className="stack">
          {shown.map((e) => {
            const pin = pins[e.id]
            const mine = assign.filter((a) => a.user_id === e.id && a.is_active)
            return (
              <button key={e.id} className="card card-btn prod-row" onClick={() => setSelected(e.id)}>
                <span className="prod-body">
                  <strong>{e.full_name}</strong>
                  <small className="muted">{emails[e.id] ?? ''}</small>
                  <small>{mine.length} sucursal(es) · PIN {pin ? (pin.disabled ? <span className="amt-bad">bloqueado</span> : 'asignado') : 'sin asignar'}</small>
                </span>
                <span className="prod-stock"><span className={e.is_active ? 'badge on' : 'badge'}>{e.is_active ? 'Activo' : 'Inactivo'}</span></span>
              </button>
            )
          })}
        </div>
      )}
      {total !== null && Object.keys(emails).length < total && (
        <Button variant="ghost" busy={loadingMore} onClick={() => void loadMore()}>
          Cargar más empleados ({Object.keys(emails).length} de {total})
        </Button>
      )}
      {creating && <CreateModal onClose={() => setCreating(false)} onDone={() => { setCreating(false); ok('Empleado creado'); void load() }} />}
      {current && (
        <EmployeeModal emp={current} email={emails[current.id] ?? ''} rows={assign.filter((a) => a.user_id === current.id)}
          pin={pins[current.id]} onClose={() => setSelected(null)} reload={load} />
      )}
    </div>
  )
}

function CreateModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { businesses, branches } = useAuth()
  const { err } = useUi()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState(genPassword())
  const [pin, setPin] = useState('')
  const [chosen, setChosen] = useState<Record<string, { discount: boolean; collect: boolean }>>({})
  const [busy, setBusy] = useState(false)

  const toggle = (id: string) => setChosen((c) => { const n = { ...c }; if (n[id]) delete n[id]; else n[id] = { discount: false, collect: false }; return n })
  const flag = (id: string, k: 'discount' | 'collect') => setChosen((c) => ({ ...c, [id]: { ...c[id], [k]: !c[id][k] } }))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const assignments = Object.entries(chosen).map(([branchId, f]) => {
        const br = branches.find((b) => b.id === branchId)
        return { business_id: br?.business_id, branch_id: branchId, can_discount: f.discount, can_collect_payments: f.collect }
      })
      // AUD-45: un empleado sin sucursal no puede trabajar en ningún lado.
      if (assignments.length === 0) throw new Error('Elige al menos una sucursal donde trabaja')
      await callEmployees({ action: 'create', full_name: name, email, password, pin, assignments })
      onDone()
    } catch (er) { err(errText(er)); setBusy(false) }
  }

  return (
    <Modal title="Nuevo empleado" onClose={onClose}>
      <form id="create-emp" className="stack" onSubmit={submit}>
        <div className="row row-2">
          <Field label="Nombre"><input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Correo"><input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        </div>
        <Field label="Contraseña inicial" hint="Entrégala en persona; puede cambiarla en Mi cuenta.">
          <div className="row"><input required minLength={10} maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)} />
            <Button type="button" variant="ghost" onClick={() => setPassword(genPassword())}>Generar</Button></div>
        </Field>
        <Field label="PIN inicial (opcional)" hint="4 dígitos; podrá cambiarlo al vincular su teléfono.">
          <input inputMode="numeric" maxLength={4} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <fieldset className="stack">
          <legend>Dónde trabaja</legend>
          {businesses.map((b) => (
            <div key={b.id} className="assign emp-business">
              <strong>{b.name}</strong>
              {branches.filter((x) => x.business_id === b.id).map((br) => (
                <div key={br.id} className="stack">
                  {/* Toda la fila es tocable: el <label> ocupa el ancho completo
                      y alterna la sucursal (clase branch-row: ver CSS a agregar;
                      el estilo en línea es el respaldo hasta que se agregue). */}
                  <label className={chosen[br.id] ? 'check branch-row on' : 'check branch-row'} style={{ width: '100%', cursor: 'pointer' }}>
                    <input type="checkbox" checked={!!chosen[br.id]} onChange={() => toggle(br.id)} />
                    <span className="grow">{br.name}</span>
                  </label>
                  {chosen[br.id] && (
                    <div className="row">
                      <label className="check"><input type="checkbox" checked={chosen[br.id].discount} onChange={() => flag(br.id, 'discount')} /> Puede dar descuentos</label>
                      <label className="check"><input type="checkbox" checked={chosen[br.id].collect} onChange={() => flag(br.id, 'collect')} /> Puede registrar abonos</label>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}
        </fieldset>
      </form>
      <div className="modal-foot">
        <Button type="submit" form="create-emp" busy={busy}>Crear empleado</Button>
      </div>
    </Modal>
  )
}

function EmployeeModal({ emp, email, rows, pin, onClose, reload }: {
  emp: Emp; email: string; rows: Assignment[]; pin?: PinRow; onClose: () => void; reload: () => Promise<void>
}) {
  const { businesses, branches, profile } = useAuth()
  const { ok, err, confirm } = useUi()
  const [devices, setDevices] = useState<Device[]>([])
  const [newPin, setNewPin] = useState('')
  const [newPw, setNewPw] = useState('')
  const [addBranch, setAddBranch] = useState('')
  // AUD-45: edición de nombre y correo del empleado.
  const [editName, setEditName] = useState(emp.full_name)
  const [editEmail, setEditEmail] = useState(email)
  const [busy, setBusy] = useState(false)

  const loadDevices = useCallback(async () => {
    const { data } = await supabase.rpc('list_employee_devices', { p_user: emp.id })
    setDevices((data as Device[]) ?? [])
  }, [emp.id])
  useEffect(() => { void loadDevices() }, [loadDevices])

  const run = (fn: () => Promise<unknown>, done: string, refresh = true) =>
    runOp(fn, done, { setBusy, err, ok, after: async () => { if (refresh) await reload(); await loadDevices() } })
  const rpc = async (name: string, args: Record<string, unknown>) => { const { error } = await supabase.rpc(name, args); if (error) throw error }
  const bName = (id: string) => businesses.find((b) => b.id === id)?.name ?? ''
  const brName = (id: string) => branches.find((b) => b.id === id)?.name ?? ''
  const free = branches.filter((b) => !rows.some((r) => r.branch_id === b.id))
  const locked = pin?.locked_until && new Date(pin.locked_until) > new Date()

  const setActive = async () => {
    const next = !emp.is_active
    if (!(await confirm(next ? `¿Reactivar a ${emp.full_name}?` : `¿Desactivar a ${emp.full_name}? No podrá entrar ni operar.`, { danger: !next, confirmText: next ? 'Reactivar' : 'Desactivar' }))) return
    await run(() => callEmployees({ action: 'set_active', user_id: emp.id, active: next }), next ? 'Empleado reactivado' : 'Empleado desactivado')
  }
  const updateAssign = (a: Assignment, patch: Partial<Assignment>) =>
    run(async () => { const { error } = await supabase.from('assignments').update(patch).eq('id', a.id); if (error) throw error }, 'Permisos actualizados')
  const addAssign = () => {
    const br = branches.find((b) => b.id === addBranch)
    if (!br || !profile) return
    return run(async () => {
      const { error } = await supabase.from('assignments').insert({ user_id: emp.id, business_id: br.business_id, branch_id: br.id, role: 'cashier', created_by: profile.id })
      if (error) throw error
      setAddBranch('')
    }, 'Sucursal asignada')
  }

  return (
    <Modal title={emp.full_name} onClose={onClose}>
      <div className="stack-lg">
        <div className="row between"><span className="muted">{email}</span><span className={emp.is_active ? 'badge on' : 'badge'}>{emp.is_active ? 'Activo' : 'Inactivo'}</span></div>
        <Button variant={emp.is_active ? 'danger' : 'primary'} busy={busy} onClick={setActive}>{emp.is_active ? 'Desactivar empleado' : 'Reactivar empleado'}</Button>

        <section className="stack">
          <h3>Editar datos</h3>
          <div className="row row-2">
            <Field label="Nombre"><input maxLength={120} value={editName} onChange={(e) => setEditName(e.target.value)} /></Field>
            <Field label="Correo"><input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} /></Field>
          </div>
          <Button variant="ghost" busy={busy} disabled={editName.trim() === emp.full_name && editEmail.trim() === email} onClick={() => run(async () => { await callEmployees({ action: 'update', user_id: emp.id, full_name: editName.trim(), email: editEmail.trim() }) }, 'Datos actualizados')}>Guardar datos</Button>
        </section>

        <section className="stack">
          <h3>Dónde trabaja y permisos</h3>
          {rows.length === 0 && <p className="muted">Sin sucursales asignadas.</p>}
          {rows.map((a) => (
            <div key={a.id} className="assign">
              <div className="row between">
                <span><strong>{bName(a.business_id)}</strong> · {brName(a.branch_id)}</span>
                <button className="link" disabled={busy} onClick={() => updateAssign(a, { is_active: !a.is_active })}>{a.is_active ? 'Quitar acceso' : 'Restablecer'}</button>
              </div>
              {a.is_active && (
                <div className="row">
                  <label className="check"><input type="checkbox" checked={a.can_discount} disabled={busy} onChange={() => updateAssign(a, { can_discount: !a.can_discount })} /> Descuentos</label>
                  <label className="check"><input type="checkbox" checked={a.can_collect_payments} disabled={busy} onChange={() => updateAssign(a, { can_collect_payments: !a.can_collect_payments })} /> Abonos</label>
                </div>
              )}
            </div>
          ))}
          {free.length > 0 && (
            <div className="row">
              <PickerField title="Agregar sucursal" placeholder="Agregar sucursal…" value={addBranch} onChange={setAddBranch} options={free.map((b) => ({ value: b.id, label: `${bName(b.business_id)} · ${b.name}` }))} />
              <Button variant="ghost" disabled={!addBranch} busy={busy} onClick={addAssign}>Asignar</Button>
            </div>
          )}
        </section>

        <section className="stack">
          <h3>PIN de acceso rápido</h3>
          <p className="muted">
            {!pin ? 'Sin PIN asignado.' : pin.disabled ? 'PIN bloqueado por demasiados intentos fallidos.' : locked ? `Bloqueado temporalmente hasta ${fmt(pin.locked_until)}.` : 'PIN asignado.'}
          </p>
          <div className="row">
            <input inputMode="numeric" maxLength={4} placeholder="Nuevo PIN (4 dígitos)" value={newPin} onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))} />
            <Button variant="ghost" disabled={newPin.length !== 4} busy={busy} onClick={() => run(async () => { await rpc('owner_set_pin', { p_user: emp.id, p_pin: newPin }); setNewPin('') }, 'PIN asignado')}>{pin ? 'Cambiar' : 'Asignar'}</Button>
          </div>
          <div className="row">
            {pin && (pin.disabled || locked || pin.failed_attempts > 0) && <Button variant="ghost" busy={busy} onClick={() => run(() => rpc('reset_pin_lock', { p_user: emp.id }), 'PIN desbloqueado')}>Desbloquear</Button>}
            {pin && <Button variant="ghost" busy={busy} onClick={async () => { if (await confirm('¿Quitar el PIN y desvincular todos sus teléfonos?', { danger: true, confirmText: 'Quitar PIN' })) await run(() => rpc('clear_employee_pin', { p_user: emp.id }), 'PIN eliminado') }}>Quitar PIN</Button>}
          </div>
        </section>

        <section className="stack">
          <h3>Teléfonos vinculados</h3>
          {devices.length === 0 && <p className="muted">Ninguno.</p>}
          {devices.map((d) => (
            <div key={d.id} className="assign row between">
              <span>{d.label || 'Teléfono'}<br /><small className="muted">Vinculado {fmt(d.created_at)} · Último uso {fmt(d.last_used_at)}</small></span>
              {d.revoked_at ? <span className="badge">Revocado</span> : <button className="link" disabled={busy} onClick={() => run(() => rpc('revoke_device', { p_device: d.id }), 'Teléfono revocado', false)}>Revocar</button>}
            </div>
          ))}
        </section>

        <section className="stack">
          <h3>Restablecer contraseña</h3>
          <div className="row">
            <input minLength={10} maxLength={72} placeholder="Nueva contraseña (mín. 10)" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
            <Button variant="ghost" type="button" onClick={() => setNewPw(genPassword())}>Generar</Button>
          </div>
          <Button variant="ghost" disabled={newPw.length < 10} busy={busy} onClick={() => run(async () => { await callEmployees({ action: 'reset_password', user_id: emp.id, password: newPw }); setNewPw('') }, 'Contraseña restablecida', false)}>Guardar contraseña</Button>
        </section>
      </div>
    </Modal>
  )
}
