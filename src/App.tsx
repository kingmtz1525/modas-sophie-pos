import { lazy } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import type { ReactNode } from 'react'
import { AuthProvider, useAuth } from './auth/AuthProvider'
import { UiProvider } from './ui/ui'
import Shell from './layout/Shell'
import Login from './pages/Login'
import Home from './pages/Home'

// Cada pantalla se descarga solo cuando se abre: la app inicia más rápido y pesa menos en el teléfono.
const Account = lazy(() => import('./pages/Account'))
const Employees = lazy(() => import('./pages/Employees'))
const Catalog = lazy(() => import('./pages/Catalog'))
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

function Gate() {
  const { status } = useAuth()
  if (status === 'loading') return <div className="splash"><span className="spinner" /></div>
  if (status === 'signedOut') return <Login />
  return <Shell />
}

// La interfaz solo oculta lo que el usuario no debe ver; la seguridad real la imponen el servidor y la base de datos.
function OwnerOnly({ children }: { children: ReactNode }) {
  const { isOwner } = useAuth()
  return isOwner ? <>{children}</> : <Navigate to="/" replace />
}

export default function App() {
  return (
    <UiProvider>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route element={<Gate />}>
              <Route index element={<Home />} />
              <Route path="venta" element={<Pos />} />
              <Route path="caja" element={<Caja />} />
              <Route path="inventario" element={<Inventory />} />
              <Route path="clientes" element={<Customers />} />
              <Route path="creditos" element={<Credits />} />
              <Route path="cambios" element={<Exchange />} />
              <Route path="catalogo" element={<OwnerOnly><Catalog /></OwnerOnly>} />
              <Route path="compras" element={<OwnerOnly><Purchases /></OwnerOnly>} />
              <Route path="gastos" element={<OwnerOnly><Expenses /></OwnerOnly>} />
              <Route path="reportes" element={<OwnerOnly><Reports /></OwnerOnly>} />
              <Route path="auditoria" element={<OwnerOnly><Audit /></OwnerOnly>} />
              <Route path="ventas" element={<Sales />} />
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
