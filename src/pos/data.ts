import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { fetchAll, norm } from '../lib/fetchAll'
import { bustCatalogCache, cached } from '../lib/catalogCache'
import { branchKey, readJson, writeJson } from '../lib/storage'
import type { CashSession, Customer, PayMethod, Variant } from '../types'

export async function fetchOpenSession(branchId: string, uid: string): Promise<CashSession | null> {
  const { data, error } = await supabase.from('cash_sessions')
    .select('id,branch_id,opening_amount,opened_at,status')
    .eq('branch_id', branchId).eq('cashier_id', uid).eq('status', 'open').maybeSingle()
  if (error) throw error
  return data as CashSession | null
}

export interface VariantRow extends Variant { label: string; brand: string; models: string; haystack: string; productName: string }
export interface PosProduct { id: string; name: string; brand: string; category_id: string | null; compatible_models: string[] | null }
export interface PosCategory { id: string; name: string }

/**
 * Copia guardada del catálogo en este teléfono (AUD-31). Después de cada
 * carga correcta se guarda todo lo necesario para vender (productos,
 * variantes, existencias, métodos, clientes, categorías y la caja abierta).
 * Si no hay internet al abrir Venta, se vende con esa copia y se avisa de
 * qué día es: el servidor revisa las existencias al sincronizar, así que una
 * venta sin stock suficiente queda pendiente con su error en vez de perderse.
 */
interface PosSnapshot {
  at: string
  products: PosProduct[]
  rows: VariantRow[]
  categories: PosCategory[]
  stock: Record<string, number>
  methods: PayMethod[]
  customers: Customer[]
  session: CashSession | null
}

/** Datos del punto de venta del negocio y la sucursal activos (RLS ya limita lo que cada usuario puede ver). */
export function usePosData() {
  const { business, branch, profile } = useAuth()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [offline, setOffline] = useState(false)
  const [offlineAt, setOfflineAt] = useState<string | null>(null)
  const [rows, setRows] = useState<VariantRow[]>([])
  const [products, setProducts] = useState<PosProduct[]>([])
  const [categories, setCategories] = useState<PosCategory[]>([])
  const [stock, setStock] = useState<Record<string, number>>({})
  const [methods, setMethods] = useState<PayMethod[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [session, setSession] = useState<CashSession | null>(null)

  const load = useCallback(async (fresh = false) => {
    if (!business || !branch || !profile) return
    // AUD-17: la recarga explícita (tras una venta) siempre trae datos
    // frescos; la carga normal reutiliza la caché de 60 s.
    if (fresh) bustCatalogCache()
    setLoading(true); setError(null)
    try {
      // AUD-09: sin .limit(1000). Con fetchAll se traen todas las variantes en
      // páginas de 1000 con orden estable; antes, un catálogo mayor a 1000
      // variantes dejaba productos sin vender y sin avisar.
      const [p, v, s, m, c, cs, cat] = await Promise.all([
        cached(`prods:${business.id}`, () => fetchAll<PosProduct>((a, b) => supabase.from('products').select('id,business_id,name,brand,compatible_models,category_id').eq('business_id', business.id).eq('is_active', true).order('name').order('id').range(a, b))),
        cached(`vars:${business.id}`, () => fetchAll<Variant>((a, b) => supabase.from('product_variants').select('id,product_id,sku,size,color,sale_price,min_stock').eq('business_id', business.id).eq('is_active', true).order('sku').order('id').range(a, b))),
        cached(`stock:${branch.id}`, () => fetchAll<{ variant_id: string; quantity: number }>((a, b) => supabase.from('stock_levels').select('variant_id,quantity').eq('branch_id', branch.id).order('variant_id').range(a, b))),
        supabase.from('payment_methods').select('id,name,kind,fee_percent,fee_fixed,fee_iva').eq('business_id', business.id).eq('is_active', true).order('name'),
        cached(`cust:${branch.id}`, () => fetchAll<Customer>((a, b) => supabase.from('customers').select('id,name,phone').eq('branch_id', branch.id).eq('is_active', true).order('name').order('id').range(a, b))),
        fetchOpenSession(branch.id, profile.id),
        supabase.from('categories').select('id,name').eq('business_id', business.id).eq('is_active', true).order('name'),
      ])
      for (const r of [m, cat]) if (r.error) throw r.error
      const prods = new Map((p as PosProduct[]).map((x) => [x.id, x]))
      setProducts(p as PosProduct[])
      setCategories(cat.data as PosCategory[])
      const cats = new Map((cat.data as PosCategory[]).map((x) => [x.id, x.name]))
      const list: VariantRow[] = []
      for (const x of v as Variant[]) {
        const pr = prods.get(x.product_id)
        if (!pr) continue
        const label = [pr.name, x.size, x.color].filter(Boolean).join(' · ')
        const models = (pr.compatible_models ?? []).join(' ')
        // Búsqueda sin acentos y por categoría: "pantalon" encuentra "PANTALÓN" y "cargadores" encuentra un cargador
        list.push({ ...x, label, brand: pr.brand, models, productName: pr.name, haystack: norm(`${pr.name} ${pr.brand} ${x.sku ?? ''} ${x.size} ${x.color} ${models} ${cats.get(pr.category_id ?? '') ?? ''}`) })
      }
      list.sort((a, b) => a.label.localeCompare(b.label))
      setRows(list)
      const stockMap = Object.fromEntries((s as { variant_id: string; quantity: number }[]).map((r) => [r.variant_id, r.quantity]))
      setStock(stockMap)
      setMethods(m.data as PayMethod[])
      setCustomers(c as Customer[])
      setSession(cs)
      setOffline(false); setOfflineAt(null)
      // AUD-31: guardar la copia para vender sin internet.
      writeJson(branchKey(profile.id, branch.id, 'pos-snapshot'), {
        at: new Date().toISOString(),
        products: p as PosProduct[],
        rows: list,
        categories: cat.data as PosCategory[],
        stock: stockMap,
        methods: m.data as PayMethod[],
        customers: c as Customer[],
        session: cs,
      } satisfies PosSnapshot)
    } catch (e) {
      // AUD-31: sin internet se vende con la última copia guardada.
      const snap = readJson<PosSnapshot>(branchKey(profile.id, branch.id, 'pos-snapshot'))
      if (snap && Array.isArray(snap.rows)) {
        setProducts(snap.products ?? [])
        setCategories(snap.categories ?? [])
        setRows(snap.rows)
        setStock(snap.stock ?? {})
        setMethods(snap.methods ?? [])
        setCustomers(snap.customers ?? [])
        setSession(snap.session ?? null)
        setOffline(true); setOfflineAt(snap.at ?? null); setError(null)
      } else {
        setError(errText(e, 'No se pudieron cargar los datos. Revisa tu conexión.'))
      }
    } finally { setLoading(false) }
  }, [business, branch, profile])

  useEffect(() => { void load() }, [load])
  return { loading, error, offline, offlineAt, rows, products, categories, stock, methods, customers, session, reload: () => load(true), setCustomers }
}
