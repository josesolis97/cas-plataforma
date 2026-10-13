import type { ReactNode } from 'react'
import { Navigate } from 'react-router'
import { useSession } from '@/features/auth/hooks'

/** Solo deja pasar a administradores; el servicio de auditoría lo vuelve a comprobar en el servidor */
export function RequireAdmin({ children }: { children: ReactNode }) {
  const user = useSession().data
  if (!user?.admin) return <Navigate to="/" replace />
  return children
}
