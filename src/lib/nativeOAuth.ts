/**
 * Inicio con Google dentro de la APK instalada ("Sophie POS Web", Capacitor).
 *
 * En la APK, el botón de Google NO puede usar el flujo web: Capacitor abre
 * las URLs externas (Supabase/Google) con intent del sistema y la sesión se
 * quedaba en Chrome, nunca regresaba a la APK. Aquí se usa el flujo nativo:
 * PKCE + deep link + Chrome Custom Tab.
 *
 *  1. `signInGoogleNative` pide la URL de autorización a Supabase (PKCE,
 *     `skipBrowserRedirect: true` para que no navegue sola) y la abre con
 *     el plugin Browser (Custom Tab, comparte las cuentas de Chrome).
 *  2. Supabase regresa a `com.modassophie.pos.webview://auth/callback?code=...`
 *     y Android reabre la APK con ese deep link (intent-filter en
 *     AndroidManifest, lo pone `scripts/patch-android-manifest.mjs`).
 *  3. `setupNativeOAuthReturn` escucha `appUrlOpen` (y revisa `getLaunchUrl`
 *     por si la app arrancó en frío) e intercambia el código por la sesión
 *     con `exchangeCodeForSession`; el SIGNED_IN lo toma AuthProvider.
 *
 * En el navegador no se registra nada: ahí el flujo web ya funciona.
 */
import { App } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import { Capacitor } from '@capacitor/core'
import { supabase } from './supabase'
import { errText } from './errors'

export const NATIVE_AUTH_SCHEME = 'com.modassophie.pos.webview'
export const NATIVE_AUTH_HOST = 'auth'
export const NATIVE_AUTH_PATH = '/callback'
export const NATIVE_REDIRECT_URL = `${NATIVE_AUTH_SCHEME}://${NATIVE_AUTH_HOST}${NATIVE_AUTH_PATH}`

export type NativeAuthCallback =
  | { kind: 'code'; code: string; flowId?: string }
  | { kind: 'error'; message: string }

const GOOGLE_FAILED = 'No se pudo entrar con Google. Intenta de nuevo.'

/**
 * Interpreta una URL que llega a la app. Devuelve el código PKCE (con su
 * `sb_flow_id` si viene), el error que trae la URL, o `null` si no es
 * nuestro deep link o no trae ni código ni error. Pura: se puede probar
 * sin plugins.
 */
export function parseNativeAuthCallback(url: string): NativeAuthCallback | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== `${NATIVE_AUTH_SCHEME}:` || parsed.hostname !== NATIVE_AUTH_HOST || parsed.pathname !== NATIVE_AUTH_PATH) {
    return null
  }
  const code = parsed.searchParams.get('code')
  if (code) {
    const flowId = parsed.searchParams.get('sb_flow_id') ?? undefined
    return flowId ? { kind: 'code', code, flowId } : { kind: 'code', code }
  }
  const error = parsed.searchParams.get('error')
  if (error) {
    return { kind: 'error', message: parsed.searchParams.get('error_description') ?? GOOGLE_FAILED }
  }
  return null
}

let started = false

/** Solo para tests: permite volver a registrar el listener en otro caso. */
export function resetNativeOAuthReturnForTests(): void {
  started = false
}

async function closeBrowserTab(): Promise<void> {
  try {
    await Browser.close()
  } catch {
    // El tab ya estaba cerrado o el plugin no está: no pasa nada.
  }
}

/**
 * Abre el inicio con Google en un tab del navegador (Custom Tab). El
 * resultado llega por `appUrlOpen` (ver `setupNativeOAuthReturn`).
 */
export async function signInGoogleNative(): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: NATIVE_REDIRECT_URL, skipBrowserRedirect: true },
    })
    if (error) return { ok: false, message: errText(error, GOOGLE_FAILED) }
    if (!data?.url) return { ok: false, message: GOOGLE_FAILED }
    try {
      await Browser.open({ url: data.url })
    } catch {
      return { ok: false, message: 'No se pudo abrir Google. Intenta de nuevo.' }
    }
    return { ok: true }
  } catch (err) {
    return { ok: false, message: errText(err, GOOGLE_FAILED) }
  }
}

/**
 * Escucha el regreso del flujo nativo de Google. Solo en plataforma nativa;
 * en el navegador no hace nada. `onError` recibe el mensaje a mostrar (en
 * AuthProvider se guarda en `notice`, que ya se muestra en Login).
 */
export function setupNativeOAuthReturn(onError: (msg: string) => void): void {
  if (started || !Capacitor.isNativePlatform()) return
  started = true
  const handleUrl = async (url: string): Promise<void> => {
    const parsed = parseNativeAuthCallback(url)
    if (!parsed) return
    await closeBrowserTab()
    if (parsed.kind === 'error') {
      onError(parsed.message)
      return
    }
    try {
      const { error } = await supabase.auth.exchangeCodeForSession(parsed.code, parsed.flowId ? { flowId: parsed.flowId } : undefined)
      if (error) onError(GOOGLE_FAILED)
      // En éxito no hace nada más: el SIGNED_IN lo toma AuthProvider.
    } catch {
      onError(GOOGLE_FAILED)
    }
  }
  try {
    void App.addListener('appUrlOpen', (event) => {
      void handleUrl(event.url)
    }).catch(() => {
      // Sin el plugin, el regreso no se escucha: no se rompe la app.
    })
    // Arranque en frío: la app se abrió directamente con el deep link.
    void App.getLaunchUrl()
      .then((launch) => {
        if (launch?.url) void handleUrl(launch.url)
      })
      .catch(() => {
        // Sin URL de lanzamiento: no hay nada que hacer.
      })
  } catch {
    // Sin puente nativo, el regreso no se escucha: no se rompe la app.
  }
}
