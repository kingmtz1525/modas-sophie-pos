import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { getDevice } from '../lib/device'

export default function Home() {
  const { profile, isOwner, business, branch, branches, canDiscount, canCollectPayments } = useAuth()
  const noAccess = !isOwner && branches.length === 0
  return (
    <div className="stack-lg">
      <h1>Hola, {profile?.full_name || 'bienvenido'}</h1>
      {noAccess ? (
        <div className="card alert-warn">
          <strong>Aún no tienes sucursales asignadas.</strong>
          <p>Pide al dueño que te asigne tu lugar de trabajo para empezar a usar el sistema.</p>
        </div>
      ) : (
        <div className="card">
          <h2>Puesto actual</h2>
          <p className="big">{business?.name}{branch ? ` · ${branch.name}` : ''}</p>
          {!isOwner && (
            <ul className="chips">
              <li className={canDiscount ? 'chip on' : 'chip'}>Descuentos {canDiscount ? 'permitidos' : 'no permitidos'}</li>
              <li className={canCollectPayments ? 'chip on' : 'chip'}>Abonos {canCollectPayments ? 'permitidos' : 'no permitidos'}</li>
            </ul>
          )}
        </div>
      )}
      {branch && (
        <div className="row">
          <Link className="btn btn-primary" to="/venta">Punto de venta</Link>
          <Link className="btn btn-ghost" to="/caja">Caja</Link>
        </div>
      )}
      {!isOwner && !getDevice() && !noAccess && (
        <div className="card">
          <h2>Acceso rápido con PIN</h2>
          <p>Activa el PIN en este teléfono para entrar sin escribir tu contraseña cada vez.</p>
          <Link className="btn btn-primary" to="/cuenta">Activar ahora</Link>
        </div>
      )}
      {isOwner && (
        <div className="card">
          <h2>Primeros pasos</h2>
          <p>Crea las cuentas de tus cajeros, asígnales negocio y sucursal, y dales su PIN.</p>
          <Link className="btn btn-primary" to="/empleados">Ir a Empleados</Link>
        </div>
      )}
    </div>
  )
}
