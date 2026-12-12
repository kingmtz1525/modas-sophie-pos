import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { clearDevice, getDevice, saveDevice } from '../lib/device'
import { errText } from '../lib/errors'
import { getIdleMinutes, IDLE_OPTIONS, setIdleMinutes } from '../lib/settings'
import { Button, Field, useUi } from '../ui/ui'
import { APP_VERSION } from '../lib/version'

const needsPassword = (e: unknown) =>
  e instanceof Error && /Operación no permitida/.test(e.message)
    ? 'Para esto debes entrar con tu contraseña (no con PIN). Cierra sesión y vuelve a entrar con tu correo y contraseña.'
    : errText(e)

function QuickAccess() {
  const { profile } = useAuth()
  const { ok, err, confirm } = useUi()
  const [device, setDevice] = useState(getDevice())
  const [hasPin, setHasPin] = useState<boolean | null>(null)
  const [pin, setPin] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)

  const loadStatus = useCallback(async () => {
    const { data } = await supabase.rpc('my_pin_status')
    setHasPin(!!(data as { has_pin?: boolean } | null)?.has_pin)
  }, [])
  useEffect(() => { void loadStatus() }, [loadStatus])

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!/^[0-9]{4}$/.test(pin)) return err('El PIN debe tener 4 dígitos')
    if (pin !== pin2) return err('Los PIN no coinciden')
    setBusy(true)
    try {
      const { error } = await supabase.rpc('set_my_pin', { p_pin: pin })
      if (error) throw error
      if (!device) {
        const { data, error: e2 } = await supabase.rpc('enroll_device', { p_label: navigator.platform || 'Teléfono' })
        if (e2) throw e2
        const d = data as { device_id: string; secret: string }
        const cred = { deviceId: d.device_id, secret: d.secret, name: (profile?.display_name || profile?.full_name || 'Usuario').split(' ')[0] }
        saveDevice(cred); setDevice(cred)
        ok('Listo: ya puedes entrar con tu PIN en este teléfono')
      } else ok('PIN actualizado')
      setPin(''); setPin2(''); setHasPin(true)
    } catch (e) { err(needsPassword(e)) } finally { setBusy(false) }
  }

  const unlink = async () => {
    if (!device || !(await confirm('¿Desvincular este teléfono? Tendrás que entrar con tu contraseña.', { confirmText: 'Desvincular', danger: true }))) return
    const { error } = await supabase.rpc('revoke_device', { p_device: device.deviceId })
    if (error) return err(errText(error))
    clearDevice(); setDevice(null); ok('Teléfono desvinculado')
  }

  return (
    <div className="card">
      <h2>Acceso rápido con PIN</h2>
      <p className="muted">
        {device ? 'Este teléfono está vinculado: puedes entrar solo con tu PIN.' : 'Vincula este teléfono para entrar con un PIN de 4 dígitos.'}
        {' '}Solo funciona en teléfonos vinculados y se bloquea tras varios intentos fallidos.
      </p>
      <form onSubmit={save} className="stack">
        <div className="row row-2">
          <Field label={device ? 'Nuevo PIN' : hasPin ? 'Elige tu propio PIN' : 'Crea tu PIN'}>
            <input inputMode="numeric" pattern="[0-9]*" maxLength={4} type="password" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Field label="Repite el PIN">
            <input inputMode="numeric" pattern="[0-9]*" maxLength={4} type="password" autoComplete="off" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} />
          </Field>
        </div>
        <Button type="submit" busy={busy}>{device ? 'Cambiar PIN' : 'Activar PIN en este teléfono'}</Button>
      </form>
      {device && <Button variant="ghost" onClick={unlink}>Desvincular este teléfono</Button>}
    </div>
  )
}

function DisplayName() {
  const { profile, refreshProfile } = useAuth()
  const { ok, err } = useUi()
  const [name, setName] = useState(profile?.display_name ?? '')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setName(profile?.display_name ?? '') }, [profile?.display_name])
  if (!profile) return null
  const registered = (profile.full_name || '').split(' ')[0]
  const effective = name.trim() || registered
  const save = async () => {
    setBusy(true)
    try {
      const { error } = await supabase.rpc('set_my_display_name', { p_name: name.trim() })
      if (error) throw error
      await refreshProfile()
      ok('Nombre a mostrar guardado')
    } catch (e) {
      const code = (e as { code?: string })?.code
      const msg = (e as { message?: string })?.message ?? ''
      if (code === 'PGRST202' || /Could not find the function/i.test(msg)) {
        err('Falta aplicar la actualización en Supabase: en el Editor SQL, pega el archivo supabase/migrations/0007_display_name.sql y pulsa Run. Mientras tanto se sigue usando tu nombre registrado.')
      } else err(errText(e))
    } finally { setBusy(false) }
  }
  return (
    <div className="card stack">
      <h2>Nombre a mostrar</h2>
      <p className="muted">Saludo en la app y en Reportes → Ventas por cajero.</p>
      <Field label="Nombre a mostrar">
        <input maxLength={60} value={name} placeholder={registered} onChange={(e) => setName(e.target.value)} />
      </Field>
      {effective ? <p className="muted">Se verá como: Hola, {effective}.</p> : null}
      <Button onClick={save} busy={busy} disabled={name.trim() === (profile.display_name ?? '')}>Guardar nombre</Button>
    </div>
  )
}

function ChangePassword() {
  const { ok, err } = useUi()
  const { hasPasswordSession } = useAuth()
  const [pw, setPw] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (pw.length < 10) return err('La contraseña debe tener al menos 10 caracteres')
    setBusy(true)
    // AUD-19: desde una sesión abierta con PIN no se puede cambiar la
    // contraseña. Quien tenga el teléfono y el PIN no debe poder hacerse
    // con una credencial persistente. Se comprueba el claim `amr` del token,
    // igual que hace private.has_password_session() en el servidor.
    if (!(await hasPasswordSession())) {
      setBusy(false)
      return err('Para cambiar la contraseña debes entrar con tu contraseña (no con PIN). Cierra sesión y vuelve a entrar con tu correo y contraseña.')
    }
    // El cambio pasa por la Edge Function change-password, que vuelve a
    // comprobar la sesión en el servidor: el control de arriba es solo
    // para dar un mensaje claro antes de llamar.
    const { error } = await supabase.functions.invoke('change-password', { body: { password: pw } })
    setBusy(false)
    if (error) return err(errText(error))
    setPw(''); ok('Contraseña actualizada')
  }
  return (
    <form className="card stack" onSubmit={submit}>
      <h2>Cambiar contraseña</h2>
      <Field label="Nueva contraseña" hint="Mínimo 10 caracteres">
        <input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
      </Field>
      {/* Deshabilitado (pálido) hasta escribir algo, como Guardar nombre;
          la validación de mínimo 10 al guardar no cambia. */}
      <Button type="submit" busy={busy} disabled={pw.length === 0}>Guardar contraseña</Button>
    </form>
  )
}

function TicketPaper() {
  const [width, setWidthState] = useState<'58' | '80'>(() => (localStorage.getItem('msp.ticket-width') === '58' ? '58' : '80'))
  const setWidth = (w: '58' | '80') => { setWidthState(w); try { localStorage.setItem('msp.ticket-width', w) } catch { /* sin almacenamiento */ } }
  return (
    <div className="card stack">
      <h2>Ticket e impresora</h2>
      <p className="muted">Rollo térmico para imprimir y enviar por Bluetooth sin preguntar.</p>
      <div className="row">
        <button type="button" className={width === '58' ? 'cat-chip on' : 'cat-chip'} onClick={() => setWidth('58')}>58mm</button>
        <button type="button" className={width === '80' ? 'cat-chip on' : 'cat-chip'} onClick={() => setWidth('80')}>80mm</button>
      </div>
    </div>
  )
}

export default function Account() {
  const { profile, isOwner, business, branch, lock, signOut } = useAuth()
  const [idle, setIdle] = useState(getIdleMinutes())
  return (
    <div className="stack-lg narrow account-page">
      <h1>Mi cuenta</h1>
      <div className="card account-profile">
        <div className="row between">
          <p className="big">{profile?.display_name?.trim() || profile?.full_name || 'Usuario'}</p>
          <span className={isOwner ? 'badge on' : 'badge'}>{isOwner ? 'Dueño' : 'Vendedora'}</span>
        </div>
        <p className="muted">{[business?.name, branch?.name].filter(Boolean).join(' · ')}</p>
      </div>
      <DisplayName />
      <TicketPaper />
      {!isOwner && <QuickAccess />}
      <div className="card stack">
        <h2>Bloqueo automático</h2>
        <div className="field"><span>Bloquear tras inactividad</span>
          <div className="idle-grid">
            {IDLE_OPTIONS.map((m) => (
              <button key={m} type="button" className={idle === m ? 'pay-chip pay-chip-sub on' : 'pay-chip pay-chip-sub'} onClick={() => { setIdle(m); setIdleMinutes(m) }}>{m} min</button>
            ))}
            {isOwner && (
              <button type="button" className={idle === 0 ? 'pay-chip pay-chip-sub on' : 'pay-chip pay-chip-sub'} onClick={() => { setIdle(0); setIdleMinutes(0) }}>Nunca</button>
            )}
          </div>
          <small>Al bloquear se cierra la sesión; tus ventas en curso se conservan.</small>
        </div>
        <div className="row">
          <Button variant="ghost" onClick={() => void lock()}>Bloquear ahora</Button>
          <Button variant="ghost" className="btn-danger-soft" onClick={() => void signOut()}>Cerrar sesión</Button>
        </div>
      </div>
      <ChangePassword />
      <p className="muted" style={{ textAlign: 'center' }}>Versión {APP_VERSION}</p>
    </div>
  )
}
