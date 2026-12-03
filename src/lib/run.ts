import { errText } from './errors'

export interface RunOpts {
  setBusy: (b: boolean) => void
  err: (m: string) => void
  ok: (m: string) => void
  /** Se ejecuta tras una operación exitosa (p. ej. recargar la lista). */
  after?: () => Promise<unknown> | unknown
  /** Traduce el error a un mensaje legible (por defecto, el mensaje tal cual). */
  explain?: (e: unknown) => string
}

/** AUD-77: una sola forma de ejecutar operaciones con estado de ocupado,
 *  error y aviso de éxito. Acepta funciones que devuelven { error }
 *  (consultas de Supabase) o que lanzan su propio error. Devuelve true si
 *  la operación salió bien, para no seguir adelante cuando algo falló. */
export async function runOp(
  fn: () => PromiseLike<{ error?: { message: string } | null } | unknown>,
  done: string,
  opts: RunOpts,
): Promise<boolean> {
  opts.setBusy(true)
  try {
    const r = await fn()
    const e = r && typeof r === 'object' && 'error' in r ? (r as { error: { message: string } | null }).error : null
    if (e) throw new Error(e.message)
    await opts.after?.()
    opts.ok(done)
    return true
  } catch (x) {
    opts.err(opts.explain ? opts.explain(x) : errText(x))
    return false
  } finally {
    opts.setBusy(false)
  }
}
