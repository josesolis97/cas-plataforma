import { STATUS_META, type Tone } from '@/features/documents/status'
import type { Meta } from './status'

// Same palette as the document status badges, so a tone reads the same everywhere
const TONE_COLOR: Record<Tone, string> = {
  ok: STATUS_META.vigente.color,
  warn: STATUS_META.proximo.color,
  critical: STATUS_META.critico.color,
  expired: STATUS_META.vencido.color,
  neutral: STATUS_META.no_expiry.color,
}

/** Pill for a verdict or stop status; the label and tone come from status.ts */
export function Badge({ meta }: { meta: Meta }) {
  const color = TONE_COLOR[meta.tone]
  return (
    <span
      className="inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium"
      style={{ color, borderColor: `color-mix(in srgb, ${color} 35%, transparent)`, backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)` }}
    >
      {meta.label}
    </span>
  )
}
