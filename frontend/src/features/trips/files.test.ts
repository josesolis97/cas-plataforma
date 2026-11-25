import { describe, expect, it } from 'vitest'
import { MAX_FILE_BYTES } from '@/features/documents/service'
import { checkProofFile, FILE_LIMIT_TEXT, MAX_REMITO_FILES } from './files'

const file = (type: string, size = 100) => new File([new Uint8Array(size)], 'p', { type })

describe('checkProofFile', () => {
  it.each(['application/pdf', 'image/jpeg', 'image/png'])('accepts %s', (type) => {
    expect(checkProofFile(file(type), 0)).toBeNull()
  })

  it('rejects other types and empty files before any request', () => {
    expect(checkProofFile(file('image/gif'), 0)).toMatch(/PDF, JPG o PNG/)
    expect(checkProofFile(file('application/pdf', 0), 0)).not.toBeNull()
  })

  it('accepts exactly 10 MiB and rejects one byte more', () => {
    expect(checkProofFile(file('application/pdf', MAX_FILE_BYTES), 0)).toBeNull()
    expect(checkProofFile(file('application/pdf', MAX_FILE_BYTES + 1), 0)).toMatch(/10 MB/)
  })

  it('refuses the 11th file with the limit message', () => {
    expect(MAX_REMITO_FILES).toBe(10)
    expect(checkProofFile(file('application/pdf'), 9)).toBeNull()
    expect(checkProofFile(file('application/pdf'), 10)).toBe(FILE_LIMIT_TEXT)
  })
})
