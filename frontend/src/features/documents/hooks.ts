import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { scheduleRollover } from './rollover'
import { createDocument, deleteDocument, deleteFile, fetchDocuments, fetchExpiries, updateDocument, uploadFile, type DocInput } from './service'

export const useDeviceDocuments = (deviceId: number) =>
  useQuery({
    queryKey: ['documents', 'device', deviceId],
    queryFn: () => fetchDocuments(deviceId),
    staleTime: 60_000,
    // No polling and no retries: a missing service should show its message once, not hammer nginx
    retry: false,
  })

/** While the last answer failed, ask again this often so the page and the indicator recover without a click */
export const EXPIRIES_RETRY_MS = 60_000

/**
 * Fleet-wide list. The shell indicator and the Vencimientos page read this one cache entry.
 * It is long-lived: it refreshes on focus (once stale) and every 30 min, or every minute while failing.
 * A failed refresh keeps the last data (react-query), so callers decide what to show with and without it.
 */
export const useExpiries = () =>
  useQuery({
    queryKey: ['documents', 'expiries'],
    queryFn: fetchExpiries,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: (q) => (q.state.status === 'error' ? EXPIRIES_RETRY_MS : 30 * 60_000),
    retry: false,
  })

/**
 * Statuses change at the Buenos Aires midnight, which the server reports as `nextRolloverAt`.
 * Refetches every documents query then; re-armed whenever an answer brings a new instant, cleared on unmount.
 */
export function useRolloverInvalidate(nextRolloverAt: string | undefined) {
  const qc = useQueryClient()
  // cancelRefetch:false joins a refetch already in flight: the shell, the page and the section all arm the same instant
  useEffect(() => scheduleRollover(nextRolloverAt, () => void qc.invalidateQueries({ queryKey: ['documents'] }, { cancelRefetch: false })), [nextRolloverAt, qc])
}

function useInvalidate() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['documents'] })
}

// Every mutation refreshes on settle, success or not: a 404 or 409 means what is on screen is out of date

export function useCreateDocument(deviceId: number) {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (input: DocInput) => createDocument(deviceId, input), onSettled: () => void invalidate() })
}

export function useUpdateDocument() {
  const invalidate = useInvalidate()
  return useMutation({
    mutationFn: (v: { id: number; input: DocInput }) => updateDocument(v.id, v.input),
    onSettled: () => void invalidate(),
  })
}

export function useDeleteDocument() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: deleteDocument, onSettled: () => void invalidate() })
}

export function useUploadFile() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: (v: { id: number; file: File }) => uploadFile(v.id, v.file), onSettled: () => void invalidate() })
}

export function useDeleteFile() {
  const invalidate = useInvalidate()
  return useMutation({ mutationFn: deleteFile, onSettled: () => void invalidate() })
}
