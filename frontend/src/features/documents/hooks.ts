import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createDocument, deleteDocument, deleteFile, fetchDocuments, updateDocument, uploadFile, type DocInput } from './service'

export const useDeviceDocuments = (deviceId: number) =>
  useQuery({
    queryKey: ['documents', 'device', deviceId],
    queryFn: () => fetchDocuments(deviceId),
    staleTime: 60_000,
    // No polling and no retries: a missing service should show its message once, not hammer nginx
    retry: false,
  })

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
