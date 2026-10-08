import { Component, type ReactNode } from 'react'

interface State {
  error: Error | null
}

/** Si falla algo del mapa, muestra un aviso en su lugar en vez de dejar toda la app en blanco */
export class MapErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error) {
    console.error('Error en el mapa:', error)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-bg p-6 text-center text-sm text-muted">
        <p>El mapa tuvo un problema.</p>
        <button
          className="rounded-lg border border-line bg-elevated px-3 py-1.5 font-medium text-fg hover:bg-hover"
          onClick={() => this.setState({ error: null })}
        >
          Recargar mapa
        </button>
      </div>
    )
  }
}
