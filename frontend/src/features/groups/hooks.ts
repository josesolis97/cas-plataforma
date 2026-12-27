import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '@/api'

/** Fast network copy instead of waiting on the offline queue */
const ALWAYS = { networkMode: 'always' } as const

export function useGroupMutations() {
  const qc = useQueryClient()
  const refresh = () => qc.invalidateQueries({ queryKey: ['groups'] })
  const create = useMutation({ ...ALWAYS, mutationFn: (v: { name: string; parentId: number | null }) => api.createGroup(v.name, v.parentId), onSuccess: refresh })
  const update = useMutation({
    ...ALWAYS,
    mutationFn: (v: { id: number; name: string; parentId: number | null }) => api.updateGroup(v.id, { name: v.name, parentId: v.parentId }),
    onSuccess: refresh,
  })
  const remove = useMutation({ ...ALWAYS, mutationFn: (id: number) => api.deleteGroup(id), onSuccess: refresh })
  const setIdle = useMutation({
    ...ALWAYS,
    mutationFn: (v: { id: number; minutes: number | null }) => api.setGroupIdle(v.id, v.minutes),
    // Los avisos de la unidad también cambian (se vincula o desvincula la notificación de ralentí)
    onSuccess: () => Promise.all([refresh(), qc.invalidateQueries({ queryKey: ['web-alerts', 'unit'] })]),
  })
  return { create, update, remove, setIdle }
}
