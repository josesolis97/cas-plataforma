import { validateFile } from '@/features/documents/service'

// Client-side pre-check of remito proof files. Same type and size rules as the documents (PDF/JPG/PNG, at most 10 MiB);
// the server enforces them again, plus the per-remito file count.

export const MAX_REMITO_FILES = 10
export const FILE_LIMIT_TEXT = `El remito ya tiene el máximo de ${MAX_REMITO_FILES} archivos.`

/** A message when `file` must not be sent, null when it may be. `current` is how many files the remito already has. */
export function checkProofFile(file: File, current: number): string | null {
  if (current >= MAX_REMITO_FILES) return FILE_LIMIT_TEXT
  return validateFile(file)
}
