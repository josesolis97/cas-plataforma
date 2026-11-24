import { Lock } from 'lucide-react'
import type { ReactNode } from 'react'
import type { User } from '@/api'
import { FullScreenSpinner } from '@/components/Spinner'
import { useSession } from '@/features/auth/hooks'
import { Empty } from '@/features/reports/ui'

function NoTripsAccess() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-3xl p-4 sm:p-6">
        <Empty>
          <div role="alert" className="space-y-2">
            <Lock className="mx-auto size-5" aria-hidden="true" />
            <p className="font-semibold text-fg">Sin acceso</p>
            <p>Tu usuario no tiene habilitado Viajes y remitos. Pedile a un administrador que lo active.</p>
          </div>
        </Empty>
      </div>
    </div>
  )
}

/** Renders `children` only for a user with casTrips; nothing below it mounts (so no trip request is made) otherwise */
export function TripsGate({ user, children }: { user: Pick<User, 'casTrips'> | null | undefined; children: ReactNode }) {
  if (!user?.casTrips) return <NoTripsAccess />
  return children
}

/** Route guard for /trips. The service checks the flag again on every call; this only avoids showing a broken page. */
export function RequireTrips({ children }: { children: ReactNode }) {
  const session = useSession()
  if (session.isPending) return <FullScreenSpinner />
  return <TripsGate user={session.data}>{children}</TripsGate>
}
