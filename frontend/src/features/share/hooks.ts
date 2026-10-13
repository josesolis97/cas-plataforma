import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createShare, fetchAllShares, fetchMyShares, revokeShare, type ShareTarget } from './service'

const KEY = ['my-shares']

export const useMyShares = () => useQuery({ queryKey: KEY, queryFn: fetchMyShares, staleTime: 30_000 })

export const useAllShares = (enabled: boolean) =>
  useQuery({ queryKey: ['all-shares'], queryFn: fetchAllShares, staleTime: 30_000, enabled })

export function useCreateShare() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { target: ShareTarget; hours: number }) => createShare(v.target, v.hours),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: KEY })
      void qc.invalidateQueries({ queryKey: ['all-shares'] })
    },
  })
}

export function useRevokeShare() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: revokeShare,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: KEY })
      void qc.invalidateQueries({ queryKey: ['all-shares'] })
    },
  })
}
