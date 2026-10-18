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
  return { create, update, remove }
}
