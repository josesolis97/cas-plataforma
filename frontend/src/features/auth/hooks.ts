import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { api, isUnreachable, type User } from '@/api'
import { trackVisit } from '@/features/audit/track'
import { disablePush } from '@/features/notifications/push'
import { useLive } from '@/stores/live'

export const useServerInfo = () =>
  useQuery({ queryKey: ['server'], queryFn: api.getServerInfo, staleTime: Infinity })

/** Cada cuánto se reintenta mientras el servidor no responde */
export const RETRY_UNREACHABLE_MS = 10_000

export const useSession = () =>
  useQuery({
    queryKey: ['session'],
    queryFn: api.getSession,
    staleTime: Infinity,
    retry: false,
    // Servidor caído: se vuelve a probar solo hasta que responda
    refetchInterval: (q) => (isUnreachable(q.state.error) ? RETRY_UNREACHABLE_MS : false),
  })

export function useLogin() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { user: string; password: string; code?: string }) => api.login(v.user, v.password, v.code),
    onSuccess: (user) => {
      qc.setQueryData(['session'], user)
      void trackVisit('login')
    },
  })
}

export function useLogout() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () => {
      // Quien cierra sesión deja de recibir push en este dispositivo (puede ser compartido)
      const user = qc.getQueryData<User | null>(['session'])
      if (user) await disablePush(user.id).catch(() => undefined)
      await api.logout()
    },
    // Solo marca la sesión como cerrada: RequireAuth desmonta la app y el login borra los datos.
    // Borrarlos acá hacía que las pantallas todavía montadas los volvieran a pedir sin sesión (401).
    onSettled: () => qc.setQueryData(['session'], null),
  })
}

/** Borra los datos de la sesión anterior cuando ya no queda ninguna pantalla que los use */
export function useClearSessionData(enabled: boolean) {
  const qc = useQueryClient()
  useEffect(() => {
    if (!enabled) return
    useLive.getState().reset()
    // La sesión y la configuración del servidor las sigue usando el login
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'session' && q.queryKey[0] !== 'server' })
  }, [enabled, qc])
}

/**
 * Cambia la contraseña de la cuenta en sesión; la sesión no cambia, así que no hay caché que invalidar.
 * Las contraseñas viajan como variables de la mutación: no se retienen (gcTime 0) y se limpian al desmontar.
 */
export function useChangePassword() {
  const m = useMutation({
    gcTime: 0,
    mutationFn: (v: { current: string; next: string; code?: string }) => api.changePassword(v.current, v.next, v.code),
  })
  const { reset } = m
  useEffect(() => reset, [reset])
  return m
}
