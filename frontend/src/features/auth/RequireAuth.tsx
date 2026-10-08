import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { ServerDown } from '@/components/ServerDown'
import { FullScreenSpinner } from '@/components/Spinner'
import { RETRY_UNREACHABLE_MS, useSession } from './hooks'

export function RequireAuth({ children }: { children: ReactNode }) {
  const session = useSession()
  const location = useLocation()

  if (session.isPending) return <FullScreenSpinner />
  // Sin respuesta del servidor no se sabe si hay sesión: avisar en vez de mandar al login
  if (session.isError && !session.data) {
    return (
      <ServerDown
        error={session.error}
        onRetry={() => session.refetch()}
        retrying={session.isFetching}
        autoRetrySeconds={RETRY_UNREACHABLE_MS / 1000}
      />
    )
  }
  if (!session.data) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  return children
}
