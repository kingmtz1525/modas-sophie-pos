import { Suspense, lazy } from 'react'
import { BrowserRouter, Link, Navigate, Route, Routes } from 'react-router-dom'
import type { ReactNode } from 'react'
import { AuthProvider, useAuth } from './auth/AuthProvider'
import { UiProvider } from './ui/ui'
import Shell from './layout/Shell'
import Login from './pages/Login'
import Home from './pages/Home'
// Aviso de Privacidad: se importa directo (no lazy) porque vive fuera del
// Suspense de Shell y debe cargar sola, sin iniciar sesión.
import Privacy from './pages/Privacy'

// Cada pantalla se descarga solo cuando se abre (Shell precarga en segundo
// plano las de uso diario tras el primer pintado): la app inicia más rápido
// y pesa menos en el teléfono.
const Account = lazy(() => import('./pages/Account'))
const Employees = lazy(() => import('./pages/Employees'))
const Catalog = lazy(() => import('./pages/Catalog'))
const PriceCards = lazy(() => import('./pages/PriceCards'))
const Inventory = lazy(() => import('./pages/Inventory'))
const Customers = lazy(() => import('./pages/Customers'))
const Credits = lazy(() => import('./pages/Credits'))
const Exchange = lazy(() => import('./pages/Exchange'))
const Purchases = lazy(() => import('./pages/Purchases'))
const Expenses = lazy(() => import('./pages/Expenses'))
const Reports = lazy(() => import('./pages/Reports'))
const Audit = lazy(() => import('./pages/Audit'))
const Pos = lazy(() => import('./pos/Pos'))
const Caja = lazy(() => import('./pages/Caja'))
const Sales = lazy(() => import('./pages/Sales'))
const OnlineOrders = lazy(() => import('./pages/OnlineOrders'))
// Tienda pública en línea: fuera del Gate, el visitante no inicia sesión.
const PublicCatalog = lazy(() => import('./pages/PublicCatalog'))
// Seguimiento público del pedido (/pedido/:folio): fuera del Gate.
const OrderTracking = lazy(() => import('./pages/OrderTracking'))

function Gate() {
  const { status, recovering } = useAuth()
  // Sesión de recuperación (enlace del correo): aunque ya haya sesión y el
  // acceso cargue, primero se muestra el formulario de nueva contraseña.
  // Sin esto el enlace metía directo a la app y el formulario era inalcanzable.
  if (recovering) return <Login />
  if (status === 'loading') return <div className="splash"><span className="spinner" /></div>
  if (status === 'signedOut') return <Login />
  return <Shell />
}

// La interfaz solo oculta lo que el usuario no debe ver; la seguridad real la imponen el servidor y la base de datos.
// AUD-75: antes redirigía a Inicio sin decir nada; ahora se explica por qué no se puede entrar.
function OwnerOnly({ children }: { children: ReactNode }) {
  const { isOwner } = useAuth()
  if (isOwner) return <>{children}</>
  return (
    <div className="stack-lg">
      <div className="card stack">
        <h1>Solo para el dueño</h1>
        <p className="muted">Esta sección solo la puede ver el dueño del negocio. Si necesitas entrar, pídele al dueño que te dé acceso.</p>
        <Link className="btn btn-ghost" to="/">Volver a Inicio</Link>
      </div>
    </div>
  )
}

export default function App() {
  return (
    <UiProvider>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            {/* Aviso de Privacidad: ruta pública, fuera del Gate — Google la
                revisa sin iniciar sesión y se enlaza desde la pantalla de
                consentimiento de OAuth. */}
            <Route path="privacidad" element={<Privacy />} />
            {/* Tienda en línea de cada negocio (/tienda/modas-sophie,
                /tienda/sophie-phone) y selector en /tienda: públicas,
                fuera del Gate, para compartir por WhatsApp/Facebook. */}
            <Route path="tienda" element={<Suspense fallback={<div className="splash"><span className="spinner" /></div>}><PublicCatalog /></Suspense>} />
            <Route path="tienda/:slug" element={<Suspense fallback={<div className="splash"><span className="spinner" /></div>}><PublicCatalog /></Suspense>} />
            <Route path="pedido/:folio" element={<Suspense fallback={<div className="splash"><span className="spinner" /></div>}><OrderTracking /></Suspense>} />
            <Route element={<Gate />}>
              <Route index element={<Home />} />
              <Route path="venta" element={<Pos />} />
              <Route path="caja" element={<Caja />} />
              <Route path="inventario" element={<Inventory />} />
              <Route path="clientes" element={<Customers />} />
              <Route path="creditos" element={<Credits />} />
              <Route path="cambios" element={<Exchange />} />
              <Route path="catalogo" element={<OwnerOnly><Catalog /></OwnerOnly>} />
              <Route path="cartulinas" element={<PriceCards />} />
              <Route path="compras" element={<OwnerOnly><Purchases /></OwnerOnly>} />
              <Route path="gastos" element={<OwnerOnly><Expenses /></OwnerOnly>} />
              <Route path="reportes" element={<OwnerOnly><Reports /></OwnerOnly>} />
              <Route path="auditoria" element={<OwnerOnly><Audit /></OwnerOnly>} />
              <Route path="ventas" element={<Sales />} />
              <Route path="pedidos" element={<OnlineOrders />} />
              <Route path="cuenta" element={<Account />} />
              <Route path="empleados" element={<OwnerOnly><Employees /></OwnerOnly>} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </UiProvider>
  )
}
