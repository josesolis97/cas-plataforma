import { RefreshCw, ServerOff, WifiOff } from 'lucide-react'
import { ApiError } from '@/api'
import { Spinner } from './Spinner'
import { Button } from './ui/button'

interface Props {
  error: unknown
  onRetry: () => void
  retrying: boolean
  /** Si se reintenta solo, cada cuántos segundos (se avisa en el panel) */
  autoRetrySeconds?: number
}

/** Pantalla completa cuando no se puede hablar con el servidor */
export function ServerDown({ error, onRetry, retrying, autoRetrySeconds }: Props) {
  // "network": el pedido ni siquiera llegó a la plataforma (sin internet, plataforma caída)
  const offline = error instanceof ApiError && error.code === 'network'
  const isApi = error instanceof ApiError && (offline || error.code === 'unavailable')
  const Icon = offline ? WifiOff : ServerOff

  return (
    <div className="flex h-full min-h-screen items-center justify-center bg-bg p-6">
      <div className="glass w-full max-w-sm animate-fade-in space-y-4 rounded-2xl p-6 text-center">
        <span className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-red-500/10 text-red-400 shadow-[0_0_32px_-8px_#ef4444]">
          <Icon className="size-6" />
        </span>
        <div className="space-y-1.5">
          <h1 className="text-base font-semibold">
            {offline ? 'Sin conexión con la plataforma' : isApi ? 'El servidor no responde' : 'Algo salió mal'}
          </h1>
          <p className="text-sm text-muted">
            {offline
              ? 'No se pudo llegar a la plataforma. Revisá tu conexión a internet.'
              : isApi
                ? 'El servidor de rastreo está apagado, en mantenimiento o sin conexión. Cuando vuelva, la plataforma se recupera sola.'
                : error instanceof Error
                  ? error.message
                  : 'Error inesperado.'}
          </p>
        </div>
        <Button className="w-full" onClick={onRetry} disabled={retrying}>
          {retrying ? <Spinner className="text-current" /> : <RefreshCw />}
          Reintentar
        </Button>
        {autoRetrySeconds && (
          <p className="text-[11px] text-faint">Se vuelve a intentar solo cada {autoRetrySeconds} segundos.</p>
        )}
      </div>
    </div>
  )
}
