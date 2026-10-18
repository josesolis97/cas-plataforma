import type { User } from '@/api/types'

type Identity = Pick<User, 'name' | 'email'> | null | undefined

/** Nombre a mostrar: las cuentas temporales o sin nombre caen al email */
export function userDisplayName(user: Identity) {
  return user?.name?.trim() || user?.email?.trim() || 'Usuario'
}

/** Inicial del avatar; "?" si no hay nombre ni email */
export function userInitial(user: Identity) {
  // Array.from separa por caracteres reales: un emoji no se corta a la mitad
  return Array.from(user?.name?.trim() || user?.email?.trim() || '?')[0].toUpperCase()
}
