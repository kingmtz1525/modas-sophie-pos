import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { norm } from '../lib/fetchAll'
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

/** Datos del punto de venta del negocio y la sucursal activos (RLS ya limita lo que cada usuario puede ver). */
export function usePosData() {
  const { business, branch, profile } = useAuth()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [rows, setRows] = useState<VariantRow[]>([])
  const [products, setProducts] = useState<PosProduct[]>([])
  const [categories, setCategories] = useState<PosCategory[]>([])
  const [stock, setStock] = useState<Record<string, number>>({})
  const [methods, setMethods] = useState<PayMethod[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [session, setSession] = useState<CashSession | null>(null)

  const load = useCallback(async () => {
    if (!business || !branch || !profile) return
    setLoading(true); setError(null)
    try {
      const [p, v, s, m, c, cs, cat] = await Promise.all([
        supabase.from('products').select('id,business_id,name,brand,compatible_models,category_id').eq('business_id', business.id).eq('is_active', true).limit(1000),
        supabase.from('product_variants').select('id,product_id,sku,size,color,sale_price,min_stock').eq('business_id', business.id).eq('is_active', true).limit(1000),
        supabase.from('stock_levels').select('variant_id,quantity').eq('branch_id', branch.id).limit(1000),
        supabase.from('payment_methods').select('id,name,kind').eq('business_id', business.id).eq('is_active', true).order('name'),
        supabase.from('customers').select('id,name,phone').eq('branch_id', branch.id).eq('is_active', true).order('name').limit(1000),
        fetchOpenSession(branch.id, profile.id),
        supabase.from('categories').select('id,name').eq('business_id', business.id).eq('is_active', true).order('name'),
      ])
      for (const r of [p, v, s, m, c, cat]) if (r.error) throw r.error
      const prods = new Map((p.data as PosProduct[]).map((x) => [x.id, x]))
      setProducts(p.data as PosProduct[])
      setCategories(cat.data as PosCategory[])
      const cats = new Map((cat.data as PosCategory[]).map((x) => [x.id, x.name]))
      const list: VariantRow[] = []
      for (const x of v.data as Variant[]) {
        const pr = prods.get(x.product_id)
        if (!pr) continue
        const label = [pr.name, x.size, x.color].filter(Boolean).join(' · ')
        const models = (pr.compatible_models ?? []).join(' ')
        // Búsqueda sin acentos y por categoría: "pantalon" encuentra "PANTALÓN" y "cargadores" encuentra un cargador
        list.push({ ...x, label, brand: pr.brand, models, productName: pr.name, haystack: norm(`${pr.name} ${pr.brand} ${x.sku} ${x.size} ${x.color} ${models} ${cats.get(pr.category_id ?? '') ?? ''}`) })
      }
      list.sort((a, b) => a.label.localeCompare(b.label))
      setRows(list)
      setStock(Object.fromEntries((s.data as { variant_id: string; quantity: number }[]).map((r) => [r.variant_id, r.quantity])))
      setMethods(m.data as PayMethod[])
      setCustomers(c.data as Customer[])
      setSession(cs)
    } catch (e) { setError(errText(e, 'No se pudieron cargar los datos. Revisa tu conexión.')) } finally { setLoading(false) }
  }, [business, branch, profile])

  useEffect(() => { void load() }, [load])
  return { loading, error, rows, products, categories, stock, methods, customers, session, reload: load, setCustomers }
}
