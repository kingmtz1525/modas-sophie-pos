// Mapa único de pantallas: lo usan el menú lateral y la pantalla de inicio. Cada pantalla valida sus permisos también en el servidor.
export interface NavItem {
  to: string; label: string; icon: string; desc: string; section: string
  ownerOnly?: boolean; hideForOwner?: boolean; needsBranch?: boolean; needsExchanges?: boolean
}

export const NAV: NavItem[] = [
  { to: '/venta', label: 'Punto de venta', icon: 'cart', desc: 'Cobrar y vender', section: 'Vender', needsBranch: true },
  { to: '/caja', label: 'Caja', icon: 'cash', desc: 'Abrir, movimientos y corte', section: 'Vender', needsBranch: true },
  { to: '/ventas', label: 'Ventas', icon: 'receipt', desc: 'Historial y tickets', section: 'Vender', needsBranch: true },
  { to: '/pedidos', label: 'Pedidos en línea', icon: 'cart', desc: 'Apartados y pedidos de la tienda', section: 'Vender', needsBranch: true },
  { to: '/cambios', label: 'Cambios', icon: 'swap', desc: 'Cambio de prendas', section: 'Vender', needsBranch: true, needsExchanges: true },
  { to: '/catalogo', label: 'Productos', icon: 'tag', desc: 'Productos, variantes y stock', section: 'Productos', ownerOnly: true, needsBranch: true },
  { to: '/cartulinas', label: 'Cartulinas', icon: 'tag', desc: 'Precios para imprimir', section: 'Productos', needsBranch: true },
  { to: '/inventario', label: 'Inventario', icon: 'box', desc: 'Consultar existencias', section: 'Productos', needsBranch: true, hideForOwner: true },
  { to: '/compras', label: 'Compras', icon: 'truck', desc: 'Proveedores y entradas', section: 'Productos', ownerOnly: true, needsBranch: true },
  { to: '/clientes', label: 'Clientes', icon: 'users', desc: 'Datos e historial', section: 'Clientes', needsBranch: true },
  { to: '/creditos', label: 'Créditos', icon: 'wallet', desc: 'Saldos y abonos', section: 'Clientes', needsBranch: true },
  { to: '/gastos', label: 'Gastos', icon: 'cash', desc: 'Salidas de dinero', section: 'Negocio', ownerOnly: true, needsBranch: true },
  { to: '/reportes', label: 'Reportes', icon: 'chart', desc: 'Ventas y ganancias', section: 'Negocio', ownerOnly: true },
  { to: '/auditoria', label: 'Auditoría', icon: 'shield', desc: 'Quién hizo qué', section: 'Negocio', ownerOnly: true },
  { to: '/empleados', label: 'Empleados', icon: 'users', desc: 'Cuentas, PIN y permisos', section: 'Equipo', ownerOnly: true },
  { to: '/cuenta', label: 'Mi cuenta', icon: 'user', desc: 'PIN, contraseña y bloqueo', section: 'Cuenta' },
]
export const SECTIONS = ['Vender', 'Productos', 'Clientes', 'Negocio', 'Equipo', 'Cuenta']

export function visibleItems(f: { isOwner: boolean; hasBranch: boolean; allowExchanges: boolean }): NavItem[] {
  return NAV.filter((n) => (!n.ownerOnly || f.isOwner) && (!n.hideForOwner || !f.isOwner) && (!n.needsBranch || f.hasBranch) && (!n.needsExchanges || f.allowExchanges))
}
export const titleFor = (path: string) => NAV.find((n) => path === n.to || path.startsWith(`${n.to}/`))?.label ?? 'MODAS SOPHIE POS'
