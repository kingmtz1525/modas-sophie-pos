/**
 * Ejecuta una promesa con límite de tiempo (AUD-12). Si se acaba el tiempo,
 * la pantalla no se queda en "ocupado" para siempre: se avisa y el usuario
 * puede reintentar. La operación de fondo puede seguir, por eso los
 * reintentos usan claves de idempotencia y nunca duplican nada.
 */
export function withTimeout<T>(p: PromiseLike<T>, ms = 30000, label = 'La operación'): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} tardó demasiado. Revisa tu conexión e inténtalo de nuevo.`)),
      ms,
    )
  })
  return Promise.race([Promise.resolve(p), timeout]).finally(() => clearTimeout(timer))
}
