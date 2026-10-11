import { cn } from '@/lib/utils'

export function Switch({
  checked,
  disabled,
  onChange,
  title,
}: {
  checked: boolean
  disabled?: boolean
  onChange: () => void
  title?: string
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={onChange}
      title={title ?? (checked ? 'Desactivar' : 'Activar')}
      className={cn(
        'relative h-5 w-9 shrink-0 rounded-full border transition-colors disabled:opacity-40',
        checked ? 'border-brand/60 bg-brand/30' : 'border-line-strong bg-hover',
      )}
    >
      <span
        className={cn(
          'absolute top-0.5 size-3.5 rounded-full transition-all',
          checked ? 'left-[18px] bg-brand' : 'left-0.5 bg-muted',
        )}
      />
    </button>
  )
}
