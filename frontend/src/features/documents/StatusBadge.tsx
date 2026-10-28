import { STATUS_META, type ExpiryStatus } from './status'

/** Traffic-light badge; the status comes from the server */
export function StatusBadge({ status }: { status: ExpiryStatus }) {
  const { label, color } = STATUS_META[status]
  return (
    <span
      data-status={status}
      className="inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium"
      style={{
        color,
        borderColor: `color-mix(in srgb, ${color} 35%, transparent)`,
        backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`,
      }}
    >
      {label}
    </span>
  )
}
