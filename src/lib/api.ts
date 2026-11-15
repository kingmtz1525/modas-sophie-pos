import { supabase, SUPABASE_KEY, SUPABASE_URL } from './supabase'

/** Administración de empleados (Edge Function "employees"). El servidor comprueba que quien llama es el dueño. */
export async function callEmployees<T = Record<string, unknown>>(body: Record<string, unknown>): Promise<T> {
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token
  if (!token) throw new Error('Tu sesión expiró. Vuelve a entrar.')
  const res = await fetch(`${SUPABASE_URL}/functions/v1/employees`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => null)
  if (!res.ok || !json?.ok) throw new Error(json?.message ?? 'No se pudo completar la operación')
  return json as T
}
