import { describe, expect, it, vi } from 'vitest'
import { NATIVE_REDIRECT_URL, parseNativeAuthCallback } from './nativeOAuth'

// parseNativeAuthCallback es pura y no toca Supabase ni los plugins; se
// simulan para que la importación no exija variables de entorno ni puente.
vi.mock('./supabase', () => ({ supabase: {}, SUPABASE_URL: 'https://ejemplo.supabase.co', SUPABASE_KEY: 'test' }))
vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn(), getLaunchUrl: vi.fn() },
}))
vi.mock('@capacitor/browser', () => ({
  Browser: { open: vi.fn(), close: vi.fn() },
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: vi.fn() },
}))

describe('parseNativeAuthCallback', () => {
  it('código válido sin sb_flow_id', () => {
    expect(parseNativeAuthCallback(`${NATIVE_REDIRECT_URL}?code=abc-123`)).toEqual({ kind: 'code', code: 'abc-123' })
  })
  it('código válido con sb_flow_id', () => {
    expect(parseNativeAuthCallback(`${NATIVE_REDIRECT_URL}?code=abc-123&sb_flow_id=flow-9`)).toEqual({
      kind: 'code',
      code: 'abc-123',
      flowId: 'flow-9',
    })
  })
  it('error con error_description usa la descripción', () => {
    expect(
      parseNativeAuthCallback(`${NATIVE_REDIRECT_URL}?error=access_denied&error_description=No+se+pudo+entrar`),
    ).toEqual({ kind: 'error', message: 'No se pudo entrar' })
  })
  it('error sin error_description usa el mensaje genérico', () => {
    const r = parseNativeAuthCallback(`${NATIVE_REDIRECT_URL}?error=server_error`)
    expect(r?.kind).toBe('error')
    if (r?.kind === 'error') expect(r.message).toBe('No se pudo entrar con Google. Intenta de nuevo.')
  })
  it('otro scheme no es nuestro deep link', () => {
    expect(parseNativeAuthCallback('https://modas-sophie-pos.pages.dev/auth/callback?code=abc-123')).toBeNull()
    expect(parseNativeAuthCallback('com.otro.app://auth/callback?code=abc-123')).toBeNull()
  })
  it('otro host u otro path no es nuestro deep link', () => {
    expect(parseNativeAuthCallback('com.modassophie.pos.webview://otro/callback?code=abc-123')).toBeNull()
    expect(parseNativeAuthCallback('com.modassophie.pos.webview://auth/otro?code=abc-123')).toBeNull()
  })
  it('URL basura devuelve null', () => {
    expect(parseNativeAuthCallback('')).toBeNull()
    expect(parseNativeAuthCallback('no es una url')).toBeNull()
    expect(parseNativeAuthCallback('com.modassophie.pos.webview://auth/callback')).toBeNull()
  })
  it('deep link sin código ni error devuelve null', () => {
    expect(parseNativeAuthCallback(`${NATIVE_REDIRECT_URL}?foo=bar`)).toBeNull()
  })
  it('error_description sin error no es un error', () => {
    expect(parseNativeAuthCallback(`${NATIVE_REDIRECT_URL}?error_description=Algo+fallo`)).toBeNull()
  })
})
