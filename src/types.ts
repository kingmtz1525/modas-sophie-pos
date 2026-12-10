export interface Profile { id: string; full_name: string; display_name?: string | null; is_owner: boolean; is_active: boolean }
export interface Business { id: string; name: string; slug: string; accent_color: string; is_active: boolean; allow_exchanges: boolean; phone: string }
export interface Branch { id: string; business_id: string; name: string; address: string; is_active: boolean }
export interface Assignment {
  id: string; user_id: string; business_id: string; branch_id: string
  is_active: boolean; can_discount: boolean; can_collect_payments: boolean
}
export interface Product { id: string; business_id: string; name: string; brand: string; compatible_models: string[] }
export interface Variant { id: string; product_id: string; sku: string | null; size: string; color: string; sale_price: number; min_stock: number }
export interface PayMethod {
  id: string; name: string; kind: 'cash' | 'card' | 'transfer' | 'other'
  /** Comisión del proveedor (Clip/Stori): null/ausente = sin comisión. */
  fee_percent?: number | null; fee_fixed?: number; fee_iva?: boolean
}
export interface Customer { id: string; name: string; phone: string }
export interface CashSession { id: string; branch_id: string; opening_amount: number; opened_at: string; status: 'open' | 'closed' }
export interface CashSummary {
  session_id: string; status: string; opening: number; sales_count: number; sales_total: number; credit_given: number
  cash_sales: number; cash_collections: number; cash_exchanges: number; cash_refunds: number
  income: number; expense: number; withdrawal: number; expected: number | null
  counted?: number | null; difference?: number | null
  by_method: { method: string; kind: string; amount: number }[]
}
