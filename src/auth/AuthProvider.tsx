import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { supabase, SUPABASE_KEY, SUPABASE_URL } from '../lib/supabase'
import { clearBranchData, clearUserData, readJson, userKey, writeJson } from '../lib/storage'
import { clearDevice, getDevice, saveDevice } from '../lib/device'
import { writeErrorContext } from '../lib/errorLog'
import { setupNativeOAuthReturn } from '../lib/nativeOAuth'
import { amrHasPassword } from '../lib/amr'
import type { Assignment, Branch, Business, Profile } from '../types'

type Status = 'loading' | 'signedOut' | 'ready'
interface Workspace { businessId: string | null; branchId: string | null }
export interface PinResult { ok: boolean; code?: string; attemptsLeft?: number; retryAfter?: number; message?: string }

interface AuthCtx {
  status: Status
  profile: Profile | null
  refreshProfile: () => Promise<void>
  isOwner: boolean
  businesses: Business[]
  branches: Branch[]
  business: Business | null
  branch: Branch | null
  branchesOfBusiness: Branch[]
  canDiscount: boolean
  canCollectPayments: boolean
  notice: string | null
  recovering: boolean
  hasPasswordSession: () => Promise<boolean>
  recoverPassword: (email: string) => Promise<void>
  resetPassword: (password: string) => Promise<void>
  signInPassword: (email: string, password: string) => Promise<void>
  signInPin: (pin: string) => Promise<PinResult>
  lock: () => Promise<void>
  signOut: () => Promise<void>
  selectWorkspace: (businessId: string, branchId?: string | null) => void
}

const Ctx = createContext<AuthCtx | null>(null)
export const useAuth = () => { const c = useContext(Ctx); if (!c) throw new Error('useAuth fuera de AuthProvider'); return c }

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>('loading')
  const [profile, setProfile] = useState<Profile | null>(null)
  const [businesses, setBusinesses] = useState<Business[]>([])
  const [branches, setBranches] = useState<Branch[]>([])
  const [assignments, setAssignments] = useState<Assignment[]>([])
  const [workspace, setWorkspace] = useState<Workspace>({ businessId: null, branchId: null })
  const [notice, setNotice] = useState<string | null>(null)
  const [recovering, setRecovering] = useState(false)
  const loadedFor = useRef<string | null>(null)

  /** Vacía todo el contexto en memoria. Con keepData=true se conservan carritos/formularios (bloqueo); si no, se borran. */
  const reset = useCallback((keepData: boolean) => {
    if (!keepData) clearUserData()
    loadedFor.current = null
    setRecovering(false)
    setProfile(null); setBusinesses([]); setBranches([]); setAssignments([])
    setWorkspace({ businessId: null, branchId: null })
    setStatus('signedOut')
  }, [])

  // El nombre a mostrar vive en profiles.display_name (migración 0007). Si la
  // columna aún no existe en la base, se vuelve a pedir el perfil sin ella para
  // que la app no se rompa: en ese caso se usa el nombre registrado.
  const loadProfile = useCallback(async (uid: string) => {
    const withName = await supabase.from('profiles').select('id,full_name,display_name,is_owner,is_active').eq('id', uid).maybeSingle()
    if (!withName.error) return withName
    if (/display_name/i.test(withName.error.message)) {
      return supabase.from('profiles').select('id,full_name,is_owner,is_active').eq('id', uid).maybeSingle()
    }
    return withName
  }, [])

  const loadAccess = useCallback(async (uid: string) => {
    const [p, b, br, a] = await Promise.all([
      loadProfile(uid),
      supabase.from('businesses').select('id,name,slug,accent_color,is_active,allow_exchanges,phone').order('name'),
      supabase.from('branches').select('id,business_id,name,address,is_active').order('name'),
      supabase.from('assignments').select('id,user_id,business_id,branch_id,is_active,can_discount,can_collect_payments').eq('user_id', uid).eq('is_active', true),
    ])
    if (p.error || b.error || br.error || a.error) throw new Error('No se pudo cargar tu acceso. Revisa tu conexión.')
    const prof = p.data as Profile | null
    if (!prof || !prof.is_active) {
      await supabase.auth.signOut({ scope: 'global' })
      reset(false)
      setNotice('Tu cuenta no está activa. Habla con el dueño.')
      return
    }
    const bs = b.data as Business[]
    const brs = br.data as Branch[]
    // El saludo del PIN usa el nombre guardado en el teléfono: si el perfil ya tiene
    // nombre a mostrar o registrado, se corrige solo para que diga el nombre de la persona.
    const dev = getDevice()
    const first = (prof.display_name || prof.full_name || '').split(' ')[0]
    if (dev && first && dev.name !== first) saveDevice({ ...dev, name: first })
    const saved = readJson<Workspace>(userKey(uid, 'workspace'))
    const bizId = saved?.businessId && bs.some((x) => x.id === saved.businessId) ? saved.businessId : bs[0]?.id ?? null
    const ofBiz = brs.filter((x) => x.business_id === bizId)
    const brId = saved?.branchId && ofBiz.some((x) => x.id === saved.branchId) ? saved.branchId : ofBiz[0]?.id ?? null
    setProfile(prof); setBusinesses(bs); setBranches(brs); setAssignments(a.data as Assignment[])
    setWorkspace({ businessId: bizId, branchId: brId })
    setNotice(null)
    setStatus('ready')
  }, [reset, loadProfile])

  const refreshProfile = useCallback(async () => {
    if (!profile) return
    await loadAccess(profile.id)
  }, [profile, loadAccess])

  // Regreso del inicio con Google dentro de la APK instalada (flujo nativo
  // PKCE + deep link, ver nativeOAuth.ts): si el intercambio falla, el aviso
  // se muestra en la pantalla de Login. En el navegador no se registra nada.
  useEffect(() => {
    setupNativeOAuthReturn((msg) => setNotice(msg))
  }, [])

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      // No se llaman APIs de Supabase dentro del callback (evita bloqueos); se difiere.
      setTimeout(() => {
        if (!session) { reset(true); return }
        if (event === 'PASSWORD_RECOVERY') setRecovering(true)
        if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'PASSWORD_RECOVERY') {
          if (loadedFor.current === session.user.id) return
          if (loadedFor.current && loadedFor.current !== session.user.id) clearUserData() // cambio de empleado
          loadedFor.current = session.user.id
          loadAccess(session.user.id).catch((e: unknown) => {
            // AUD-47: si la sesión expiró, se dice tal cual en vez de un error genérico.
            const m = e instanceof Error ? e.message : ''
            setNotice(/jwt|expir|token|sesión/i.test(m) ? 'Tu sesión expiró. Vuelve a entrar.' : (m || 'No se pudo cargar tu acceso'))
            loadedFor.current = null
            setStatus('signedOut')
          })
        }
      }, 0)
    })
    return () => data.subscription.unsubscribe()
  }, [loadAccess, reset])

  // AUD-61: contexto para el reporte remoto de errores (negocio, sucursal,
  // empleado): cada error enviado a la base lleva de dónde vino.
  useEffect(() => {
    writeErrorContext({ userId: profile?.id ?? null, businessId: workspace.businessId, branchId: workspace.branchId })
  }, [profile, workspace])

  const signInPassword = useCallback(async (email: string, password: string) => {
    setNotice(null)
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password })
    if (error) throw error
  }, [])

  const signInPin = useCallback(async (pin: string): Promise<PinResult> => {
    const dev = getDevice()
    if (!dev) return { ok: false, code: 'invalid' }
    setNotice(null)
    let res: Response
    // AUD-12: el inicio con PIN no se queda colgado si el servidor no responde.
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 30000)
    try {
      res = await fetch(`${SUPABASE_URL}/functions/v1/pin-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY },
        body: JSON.stringify({ device_id: dev.deviceId, device_secret: dev.secret, pin }),
        signal: ctrl.signal,
      })
    } catch { return { ok: false, code: 'network' } } finally { clearTimeout(timer) }
    const j = await res.json().catch(() => null)
    if (res.ok && j?.ok && typeof j.token_hash === 'string') {
      const { error } = await supabase.auth.verifyOtp({ token_hash: j.token_hash, type: 'magiclink' })
      return error ? { ok: false, code: 'error' } : { ok: true }
    }
    if (j?.code === 'invalid') clearDevice()
    return { ok: false, code: j?.code ?? 'error', attemptsLeft: j?.attempts_left, retryAfter: j?.retry_after, message: j?.message }
  }, [])

  /** Bloqueo: cierra la sesión local pero conserva carritos y formularios del empleado.
   *  Se mantiene scope 'local' a propósito: el bloqueo es temporal y el PIN
   *  sigue protegiendo el equipo; solo el cierre de sesión explícito revoca. */
  const lock = useCallback(async () => { await supabase.auth.signOut({ scope: 'local' }); reset(true) }, [reset])
  /** Cierre de sesión (AUD-18): revoca el token en el servidor, no solo en el
   *  teléfono. Antes un token robado seguía válido después de cerrar sesión. */
  const signOut = useCallback(async () => { clearUserData(); await supabase.auth.signOut({ scope: 'global' }); reset(false) }, [reset])

  /** ¿La sesión actual se abrió con contraseña? (AUD-19) Se lee el claim `amr`
   *  del token, igual que hace private.has_password_session() en el servidor.
   *  Una sesión abierta con PIN no debe poder cambiar la contraseña. */
  const hasPasswordSession = useCallback(async () => {
    const { data } = await supabase.auth.getSession()
    const token = data.session?.access_token
    if (!token) return false
    try {
      const part = token.split('.')[1] ?? ''
      const b64 = part.replace(/-/g, '+').replace(/_/g, '/')
      const payload = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)))
      return amrHasPassword(payload.amr)
    } catch { return false }
  }, [])

  /** Recuperación de contraseña (AUD-33): envía el correo de restablecimiento.
   *  Sin redirectTo: Supabase usa la URL del sitio configurada en el panel. */
  const recoverPassword = useCallback(async (email: string) => {
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase())
    if (error) throw error
  }, [])
  /** Nueva contraseña tras abrir el enlace de recuperación. */
  const resetPassword = useCallback(async (password: string) => {
    const { error } = await supabase.auth.updateUser({ password })
    if (error) throw error
    setRecovering(false)
  }, [])

  const selectWorkspace = useCallback((businessId: string, branchId?: string | null) => {
    if (!profile) return
    const ofBiz = branches.filter((b) => b.business_id === businessId)
    const nextBranch = branchId && ofBiz.some((b) => b.id === branchId) ? branchId : ofBiz[0]?.id ?? null
    if (workspace.branchId && workspace.branchId !== nextBranch) clearBranchData(profile.id, workspace.branchId)
    const next = { businessId, branchId: nextBranch }
    writeJson(userKey(profile.id, 'workspace'), next)
    setWorkspace(next)
  }, [profile, branches, workspace.branchId])

  const value = useMemo<AuthCtx>(() => {
    const isOwner = profile?.is_owner ?? false
    const business = businesses.find((b) => b.id === workspace.businessId) ?? null
    const branch = branches.find((b) => b.id === workspace.branchId) ?? null
    const mine = assignments.find((a) => a.branch_id === workspace.branchId)
    return {
      status, profile, refreshProfile, isOwner, businesses, branches, business, branch,
      branchesOfBusiness: branches.filter((b) => b.business_id === workspace.businessId),
      canDiscount: isOwner || !!mine?.can_discount,
      canCollectPayments: isOwner || !!mine?.can_collect_payments,
      notice, recovering, hasPasswordSession, recoverPassword, resetPassword,
      signInPassword, signInPin, lock, signOut, selectWorkspace,
    }
  }, [status, profile, refreshProfile, businesses, branches, assignments, workspace, notice, recovering, hasPasswordSession, recoverPassword, resetPassword, signInPassword, signInPin, lock, signOut, selectWorkspace])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
