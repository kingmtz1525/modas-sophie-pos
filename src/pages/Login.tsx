import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { LOGO_SOPHIE_DATA_URI } from '../assets/logoSophie'
import { LOGO_ACCESORIOS_DATA_URI } from '../assets/logoAccesorios'
import { applyTheme, readLastTheme } from '../lib/theme'
import { clearDevice, getDevice } from '../lib/device'
import { clearUserData } from '../lib/storage'
import { errText } from '../lib/errors'
import { Button, Field, Icon } from '../ui/ui'

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9']

export default function Login() {
  const { signInPassword, signInPin, notice } = useAuth()
  const [device, setDevice] = useState(getDevice())
  const [mode, setMode] = useState<'pin' | 'password'>(device ? 'pin' : 'password')
  const [pin, setPin] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [logoOk, setLogoOk] = useState(true) // si el logo no carga, se muestra el nombre en texto
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const padRef = useRef<HTMLDivElement>(null)
  // El inicio de sesión muestra el logo del último negocio usado en este teléfono
  // (así, si se bloquea por no usarlo, al volver se ve el negocio que estaba activo).
  const [lastTheme] = useState(readLastTheme)
  const logo = lastTheme.tech ? LOGO_ACCESORIOS_DATA_URI : LOGO_SOPHIE_DATA_URI
  const brandName = lastTheme.tech ? 'Accesorios Phone' : 'Modas Sophie'

  useEffect(() => { applyTheme(lastTheme.tech, lastTheme.accent) }, [lastTheme])
  useEffect(() => { if (mode === 'pin') padRef.current?.focus() }, [mode])

  const submitPin = async () => {
    if (pin.length !== 4 || busy) return
    setBusy(true); setError(null)
    const r = await signInPin(pin)
    setBusy(false)
    if (r.ok) return
    setPin('')
    if (r.code === 'wrong') setError(`PIN incorrecto. Te quedan ${r.attemptsLeft ?? 0} intento(s) antes de un bloqueo temporal.`)
    else if (r.code === 'locked') setError(`Demasiados intentos. Espera ${Math.max(1, Math.ceil((r.retryAfter ?? 900) / 60))} min o entra con tu contraseña.`)
    else if (r.code === 'disabled') setError('Tu PIN está bloqueado. Entra con tu contraseña o pide al dueño que lo restablezca.')
    else if (r.code === 'network') setError('Sin conexión con el servidor. Revisa tu internet.')
    else if (r.code === 'invalid') { setDevice(null); setMode('password'); setError('Este teléfono ya no está vinculado. Entra con tu contraseña.') }
    else setError(r.message ?? 'No se pudo iniciar con PIN. Usa tu contraseña.')
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (/^[0-9]$/.test(e.key)) setPin((p) => (p.length < 4 ? p + e.key : p))
    else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1))
    else if (e.key === 'Enter') void submitPin()
  }

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true); setError(null)
    try { await signInPassword(email, password) } catch (err) { setError(errText(err)); setBusy(false) }
  }

  const forgetDevice = () => { clearDevice(); clearUserData(); setDevice(null); setMode('password'); setError(null) }

  return (
    <div className="login">
      <div className="login-wrap">
        <div className="brand">
          {logoOk
            ? <img src={logo} className="brand-logo" alt={brandName} onError={() => setLogoOk(false)} />
            : <span className="brand-word">{brandName.toUpperCase()}</span>}
          <p className="brand-sub">PUNTO DE VENTA</p>
        </div>
        <div className="login-card">
          {notice && <div className="alert alert-err">{notice}</div>}
          {error && <div className="alert alert-err" role="alert">{error}</div>}

          {mode === 'pin' && device ? (
            <div className="pinbox" ref={padRef} tabIndex={0} onKeyDown={onKey}>
              <p className="hello">Hola, <strong>{device.name}</strong></p>
              <p className="muted">Escribe tu PIN</p>
              <div className="dots" aria-label={`${pin.length} dígitos escritos`}>
                {[0, 1, 2, 3].map((i) => <span key={i} className={i < pin.length ? 'dot on' : 'dot'} />)}
              </div>
              <div className="pad">
                {KEYS.map((k) => <button key={k} type="button" className="key" onClick={() => setPin((p) => (p.length < 4 ? p + k : p))}>{k}</button>)}
                <button type="button" className="key key-aux" onClick={() => setPin('')}>Borrar</button>
                <button type="button" className="key" onClick={() => setPin((p) => (p.length < 4 ? p + '0' : p))}>0</button>
                <button type="button" className="key key-aux" onClick={() => setPin((p) => p.slice(0, -1))}>←</button>
              </div>
              <Button onClick={submitPin} busy={busy} disabled={pin.length !== 4 || !navigator.onLine}>Entrar</Button>
              <div className="links">
                <button className="link" onClick={() => { setMode('password'); setError(null) }}>Usar mi contraseña</button>
                <button className="link" onClick={forgetDevice}>No soy {device.name}</button>
              </div>
            </div>
          ) : (
            <form onSubmit={submitPassword} className="stack">
              <Field label="Correo">
                <span className="input-icon">
                  <Icon name="mail" size={19} />
                  <input type="email" inputMode="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
                </span>
              </Field>
              <Field label="Contraseña">
                <span className="input-icon">
                  <Icon name="lock" size={19} />
                  <input type={showPw ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
                  <button type="button" className="icon-eye" aria-label={showPw ? 'Ocultar contraseña' : 'Mostrar contraseña'} onClick={() => setShowPw(!showPw)}>
                    <Icon name={showPw ? 'eye' : 'eye-off'} size={20} />
                  </button>
                </span>
              </Field>
              <Button type="submit" busy={busy} disabled={!navigator.onLine}>Entrar</Button>
              {device && <button type="button" className="link" onClick={() => { setMode('pin'); setError(null) }}>Entrar con PIN</button>}
            </form>
          )}
        </div>
        <p className="fine">Acceso privado. Si no tienes cuenta, pídela al dueño.</p>
      </div>
    </div>
  )
}
