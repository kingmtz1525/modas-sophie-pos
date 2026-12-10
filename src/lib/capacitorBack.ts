/**
 * Regreso del teléfono en la APK de Capacitor ("Sophie POS Web").
 *
 * La actividad de Capacitor no consulta el historial del WebView: sin el
 * plugin `@capacitor/app`, el gesto de regresar cierra la actividad y la
 * app se sale de una, sin que la página vea el regreso (por eso en el
 * navegador el regreso sí funcionaba y en la APK no). El plugin registra un
 * `OnBackPressedCallback` que entrega el regreso a JS; aquí se decide qué
 * hacer con él usando la misma lógica de `backStack` que en el navegador:
 * cerrar lo abierto, volver de ruta, avisar en Inicio y salir con el
 * segundo regreso (`App.exitApp()`, porque en la APK el regreso no sale
 * solo). En el navegador no se registra nada: ahí el regreso ya funciona.
 */
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { hasBackActions, isExitBackPending, systemBack } from './backStack'

let started = false

/** Solo para tests: permite volver a registrar el listener en otro caso. */
export function resetCapacitorBackButtonForTests(): void {
  started = false
}

export function setupCapacitorBackButton(): void {
  if (started || !Capacitor.isNativePlatform()) return
  started = true
  try {
    void App.addListener('backButton', () => {
      // Con algo abierto, el regreso lo cierra (nunca sale de la app).
      if (hasBackActions()) {
        systemBack()
        return
      }
      // El aviso ya está visible y la ventana sigue abierta: segundo regreso.
      if (isExitBackPending()) {
        void App.exitApp()
        return
      }
      systemBack()
    }).catch(() => {
      // Sin el plugin en la APK, el regreso sigue el comportamiento nativo.
    })
  } catch {
    // Sin puente nativo, el regreso sigue el comportamiento del navegador.
  }
}
