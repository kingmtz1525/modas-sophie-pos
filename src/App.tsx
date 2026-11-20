import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import type { ReactNode } from 'react'
import { AuthProvider, useAuth } from './auth/AuthProvider'
import { UiProvider } from './ui/ui'
import Shell from './layout/Shell'
import Login from './pages/Login'
import Home from './pages/Home'
import Account from './pages/Account'
import Employees from './pages/Employees'
import Catalog from './pages/Catalog'
import Inventory from './pages/Inventory'
import Customers from './pages/Customers'
import Credits from './pages/Credits'
import Exchange from './pages/Exchange'
import Purchases from './pages/Purchases'
import Expenses from './pages/Expenses'
import Reports from './pages/Reports'
import Audit from './pages/Audit'
import Pos from './pos/Pos'
import Caja from './pages/Caja'
import Sales from './pages/Sales'

function Gate() {
  const { status } = useAuth()
  if (status === 'loading') return <div className="splash">Cargando…</div>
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
