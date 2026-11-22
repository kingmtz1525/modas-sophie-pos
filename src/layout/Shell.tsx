import { useCallback, useEffect, useState } from 'react'
import { NavLink, Outlet } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { getIdleMinutes } from '../lib/settings'
import { Icon } from '../ui/ui'

interface NavItem { to: string; label: string; icon: string; ownerOnly?: boolean; hideForOwner?: boolean; needsBranch?: boolean; needsExchanges?: boolean }
// Se agregan módulos aquí a medida que existen; cada módulo valida sus permisos también en el servidor.
const NAV: NavItem[] = [
  { to: '/', label: 'Inicio', icon: 'home' },
  { to: '/venta', label: 'Punto de venta', icon: 'cart', needsBranch: true },
  { to: '/caja', label: 'Caja', icon: 'cash', needsBranch: true },
  { to: '/ventas', label: 'Ventas', icon: 'receipt', needsBranch: true },
  { to: '/cambios', label: 'Cambios', icon: 'receipt', needsBranch: true, needsExchanges: true },
  { to: '/inventario', label: 'Inventario', icon: 'box', needsBranch: true, hideForOwner: true },
  { to: '/clientes', label: 'Clientes', icon: 'users', needsBranch: true },
  { to: '/creditos', label: 'Créditos', icon: 'receipt', needsBranch: true },
  { to: '/catalogo', label: 'Productos e inventario', icon: 'tag', ownerOnly: true, needsBranch: true },
  { to: '/compras', label: 'Compras', icon: 'box', ownerOnly: true, needsBranch: true },
  { to: '/gastos', label: 'Gastos', icon: 'cash', ownerOnly: true, needsBranch: true },
  { to: '/reportes', label: 'Reportes', icon: 'receipt', ownerOnly: true },
  { to: '/auditoria', label: 'Auditoría', icon: 'lock', ownerOnly: true },
  { to: '/empleados', label: 'Empleados', icon: 'users', ownerOnly: true },
  { to: '/cuenta', label: 'Mi cuenta', icon: 'user' },
]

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

export default function Shell() {
  const { profile, isOwner, businesses, business, branch, branchesOfBusiness, selectWorkspace, lock, signOut } = useAuth()
  const [open, setOpen] = useState(false)
  const online = useOnline()
  const doLock = useCallback(() => { void lock() }, [lock])
  useIdleLock(doLock)

  const items = NAV.filter((n) => (!n.ownerOnly || isOwner) && (!n.hideForOwner || !isOwner) && (!n.needsBranch || !!branch) && (!n.needsExchanges || !!business?.allow_exchanges))
  const accent = business?.accent_color ?? '#9d174d'
  const key = `${business?.id ?? 'x'}:${branch?.id ?? 'x'}` // al cambiar negocio o sucursal, las pantallas se recargan por completo

  return (
    <div className="app" style={{ ['--accent' as string]: accent }}>
      {open && <div className="scrim" onClick={() => setOpen(false)} />}
      <aside className={open ? 'sidebar open' : 'sidebar'}>
        <div className="side-brand"><img src="/icon.svg" alt="" width="36" height="36" /><span>MODAS SOPHIE POS</span></div>
        <nav>
          {items.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} onClick={() => setOpen(false)} className={({ isActive }) => (isActive ? 'nav on' : 'nav')}>
              <Icon name={n.icon} /> {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="side-foot">
          <div className="who"><strong>{profile?.full_name || 'Usuario'}</strong><small>{isOwner ? 'Dueño' : 'Cajero'}</small></div>
          <button className="nav" onClick={doLock}><Icon name="lock" /> Bloquear</button>
          <button className="nav" onClick={() => void signOut()}><Icon name="logout" /> Cerrar sesión</button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="icon-btn menu-btn" onClick={() => setOpen(true)} aria-label="Abrir menú"><Icon name="menu" /></button>
          <div className="workspace">
            {businesses.length > 1 ? (
              <div className="tabs" role="tablist">
                {businesses.map((b) => (
                  <button key={b.id} role="tab" aria-selected={b.id === business?.id} className={b.id === business?.id ? 'tab on' : 'tab'}
                    style={{ ['--tab' as string]: b.accent_color }} onClick={() => selectWorkspace(b.id)}>{b.name}</button>
                ))}
              </div>
            ) : business ? <span className="biz-name">{business.name}</span> : null}
            {branchesOfBusiness.length > 1 ? (
              <select aria-label="Sucursal" value={branch?.id ?? ''} onChange={(e) => business && selectWorkspace(business.id, e.target.value)}>
                {branchesOfBusiness.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            ) : branch ? <span className="branch-name">{branch.name}</span> : null}
          </div>
        </header>
        {!online && <div className="offline"><Icon name="wifi" size={18} /> Sin conexión. Las ventas y operaciones están desactivadas hasta que vuelva el internet.</div>}
        <main className="content" key={key}><Outlet /></main>
      </div>
    </div>
  )
}
