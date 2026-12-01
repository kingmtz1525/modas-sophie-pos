import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { getIdleMinutes } from '../lib/settings'
import { Icon, Modal, useBodyScrollLock } from '../ui/ui'
import { SECTIONS, titleFor, visibleItems } from './nav'

function useIdleLock(onLock: () => void) {
  useEffect(() => {
    let last = Date.now()
    const bump = () => { last = Date.now() }
    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll']
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }))
    const t = setInterval(() => {
      const minutes = getIdleMinutes()
      if (minutes > 0 && Date.now() - last > minutes * 60_000) onLock()
    }, 10_000)
    return () => { events.forEach((e) => window.removeEventListener(e, bump)); clearInterval(t) }
  }, [onLock])
}

function useOnline() {
  const [on, setOn] = useState(navigator.onLine)
  useEffect(() => {
    const a = () => setOn(true), b = () => setOn(false)
    window.addEventListener('online', a); window.addEventListener('offline', b)
    return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b) }
  }, [])
  return on
}

/** Hoja inferior para cambiar de negocio o sucursal (solo muestra lo que el usuario tiene autorizado). */
function WorkspaceSheet({ onClose }: { onClose: () => void }) {
  const { businesses, business, branch, branchesOfBusiness, selectWorkspace } = useAuth()
  return (
    <Modal title="Negocio y sucursal" onClose={onClose}>
      <div className="stack">
        {businesses.length > 1 && (
          <>
            <h3 className="sec-title">Negocio</h3>
            {businesses.map((b) => (
              <button key={b.id} className="sheet-item" onClick={() => selectWorkspace(b.id)}>
                <span className="dot-color" style={{ background: b.accent_color }} />
                <span className="grow">{b.name}</span>
                {b.id === business?.id && <Icon name="check" size={20} />}
              </button>
            ))}
          </>
        )}
        {branchesOfBusiness.length > 1 && (
          <>
            <h3 className="sec-title">Sucursal</h3>
            {branchesOfBusiness.map((b) => (
              <button key={b.id} className="sheet-item" onClick={() => { if (business) selectWorkspace(business.id, b.id); onClose() }}>
                <Icon name="store" size={20} />
                <span className="grow">{b.name}</span>
                {b.id === branch?.id && <Icon name="check" size={20} />}
              </button>
            ))}
          </>
        )}
      </div>
    </Modal>
  )
}

export default function Shell() {
  const { profile, isOwner, businesses, business, branch, branchesOfBusiness, lock, signOut } = useAuth()
  const [drawer, setDrawer] = useState(false)
  const [sheet, setSheet] = useState(false)
  const online = useOnline()
  const location = useLocation()
  const navigate = useNavigate()
  const doLock = useCallback(() => { void lock() }, [lock])
  useIdleLock(doLock)
  // Con el cajón abierto, la pantalla de fondo no se mueve ni recibe toques:
  // sin esto, al deslizar dentro del menú se desplazaba también la pantalla de abajo.
  useBodyScrollLock(drawer, 'no-scroll-drawer')
  const touchX = useRef<number | null>(null)
  useEffect(() => {
    if (!drawer) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawer(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawer])

  const items = useMemo(() => visibleItems({ isOwner, hasBranch: !!branch, allowExchanges: !!business?.allow_exchanges }), [isOwner, branch, business])
  const accent = business?.accent_color ?? '#9d174d'
  const isHome = location.pathname === '/'
  const canSwitch = businesses.length > 1 || branchesOfBusiness.length > 1
  const place = [business?.name, branch?.name].filter(Boolean).join(' · ')
  const key = `${business?.id ?? 'x'}:${branch?.id ?? 'x'}` // al cambiar negocio o sucursal, las pantallas se recargan por completo

  useEffect(() => { // el color de la barra del teléfono sigue al negocio elegido
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', accent)
  }, [accent])
  useEffect(() => { setDrawer(false) }, [location.pathname])

  return (
    <div className="app" style={{ ['--accent' as string]: accent }}>
      {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}
      <aside className={drawer ? 'sidebar open' : 'sidebar'} aria-hidden={!drawer && undefined}
        onTouchStart={(e) => { touchX.current = e.touches[0].clientX }}
        onTouchEnd={(e) => {
          if (touchX.current == null) return
          const dx = e.changedTouches[0].clientX - touchX.current
          touchX.current = null
          if (dx < -60) setDrawer(false) // deslizar a la izquierda cierra el menú, como en otras apps
        }}>
        <div className="side-head">
          <img src="/icon.svg" alt="" width="40" height="40" />
          <div className="who"><strong>{profile?.full_name || 'Usuario'}</strong><small>{isOwner ? 'Dueño' : 'Cajero'}</small></div>
        </div>
        <nav>
          <NavLink to="/" end className={({ isActive }) => (isActive ? 'nav on' : 'nav')}><Icon name="home" /> Inicio</NavLink>
          {SECTIONS.map((s) => {
            const list = items.filter((n) => n.section === s)
            return list.length === 0 ? null : (
              <div key={s} className="nav-group">
                <div className="nav-section">{s}</div>
                {list.map((n) => (
                  <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'nav on' : 'nav')}><Icon name={n.icon} /> {n.label}</NavLink>
                ))}
              </div>
            )
          })}
        </nav>
        <div className="side-foot">
          <button className="nav" onClick={doLock}><Icon name="lock" /> Bloquear</button>
          <button className="nav" onClick={() => void signOut()}><Icon name="logout" /> Cerrar sesión</button>
        </div>
      </aside>

      <div className="main">
        <header className="appbar">
          {isHome
            ? <button className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Abrir menú"><Icon name="menu" /></button>
            : <button className="icon-btn" onClick={() => navigate('/')} aria-label="Volver al inicio"><Icon name="back" /></button>}
          <div className="appbar-title">{isHome ? 'Inicio' : titleFor(location.pathname)}</div>
          {place && (canSwitch
            ? <button className="ws-chip" onClick={() => setSheet(true)} aria-label="Cambiar de negocio o sucursal" title={place}><Icon name="store" size={16} />{business?.name && <span className="ws-business">{business.name}</span>}{business?.name && branch?.name && <span className="ws-sep" aria-hidden="true">·</span>}<span className="ws-branch">{branch?.name}</span></button>
            : <div className="ws-chip static" title={place}><Icon name="store" size={16} />{business?.name && <span className="ws-business">{business.name}</span>}{business?.name && branch?.name && <span className="ws-sep" aria-hidden="true">·</span>}<span className="ws-branch">{branch?.name}</span></div>)}
          {!isHome && <button className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Abrir menú"><Icon name="menu" /></button>}
        </header>
        {!online && <div className="offline"><Icon name="wifi" size={18} /> Sin conexión. Las ventas y operaciones están desactivadas hasta que vuelva el internet.</div>}
        <main className="content" key={key}>
          <Suspense fallback={<div className="page-loading"><span className="spinner" />Cargando…</div>}><Outlet /></Suspense>
        </main>
      </div>
      {sheet && <WorkspaceSheet onClose={() => setSheet(false)} />}
    </div>
  )
}
