import { Component, type ReactNode } from 'react'

/**
 * AUD-13: si una pantalla falla al dibujarse, antes la app quedaba en blanco
 * hasta recargar. Ahora se muestra un mensaje claro con un botón para recargar.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    // Queda registrado en la consola para poder diagnosticarlo después.
    console.error('Error de pantalla:', error)
  }

  render() {
    if (this.state.error) {
      return (
        <div className="stack-lg narrow">
          <div className="card stack">
            <h2>Algo salió mal</h2>
            <p className="muted">Esta pantalla no se pudo mostrar. Tus datos están a salvo.</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => window.location.reload()}
            >
              Recargar la app
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
