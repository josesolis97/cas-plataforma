import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/api'
import { afterDriverDeleteInvalidations } from './driverRules'

/** Fast network copy instead of waiting on the offline queue */
const ALWAYS = { networkMode: 'always' } as const

export const useDrivers = (enabled = true) => useQuery({ queryKey: ['drivers'], queryFn: () => api.getDrivers(), enabled })

export const useUnitDriverIds = (unitId: number, enabled = true) =>
  useQuery({ queryKey: ['unit-drivers', unitId], queryFn: () => api.getUnitDriverIds(unitId), enabled })

export function useDriverMutations() {
  const qc = useQueryClient()
  const refresh = () => qc.invalidateQueries({ queryKey: ['drivers'] })
  const create = useMutation({ ...ALWAYS, mutationFn: (name: string) => api.createDriver(name), onSuccess: refresh })
  const rename = useMutation({
    ...ALWAYS,
    mutationFn: (v: { id: number; name: string }) => api.renameDriver(v.id, v.name),
    onSuccess: refresh,
  })
  const remove = useMutation({
    ...ALWAYS,
    mutationFn: (id: number) => api.deleteDriver(id),
    onSuccess: () => {
      for (const queryKey of afterDriverDeleteInvalidations()) qc.invalidateQueries({ queryKey: [...queryKey] })
    },
  })
  return { create, rename, remove }
}
