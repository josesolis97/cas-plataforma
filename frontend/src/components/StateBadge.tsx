import { CATEGORIES, type Category } from '@/lib/categories'
import { STATE_META, type UnitState } from '@/lib/status'
import { cn } from '@/lib/utils'
import { CategoryIcon } from './CategoryIcon'

export function StateDot({ state, className }: { state: UnitState; className?: string }) {
  const color = STATE_META[state].color
  return (
    <span
      className={cn('relative inline-flex size-2 shrink-0 rounded-full', className)}
      style={{ backgroundColor: color, boxShadow: state === 'offline' ? undefined : `0 0 8px ${color}` }}
    >
      {state === 'moving' && (
        <span className="absolute inset-0 animate-ping rounded-full opacity-70" style={{ backgroundColor: color }} />
      )}
    </span>
  )
}

export function StateBadge({ state }: { state: UnitState }) {
  const color = STATE_META[state].color
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium"
      style={{
        color,
        borderColor: `color-mix(in srgb, ${color} 35%, transparent)`,
        backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`,
      }}
    >
      <StateDot state={state} />
      {STATE_META[state].label}
    </span>
  )
}

/** Ícono de la categoría en un círculo del color del estado, igual que en el mapa */
export function UnitAvatar({ state, category, className }: { state: UnitState; category: Category; className?: string }) {
  const color = STATE_META[state].color
  return (
    <span
      className={cn('relative inline-flex size-9 shrink-0 items-center justify-center rounded-xl', className)}
      style={{
        color,
        backgroundColor: `color-mix(in srgb, ${color} 14%, transparent)`,
        boxShadow: `inset 0 0 0 1px color-mix(in srgb, ${color} 40%, transparent)${
          state === 'offline' ? '' : `, 0 0 16px -4px ${color}`
        }`,
      }}
      title={`${CATEGORIES[category].label} · ${STATE_META[state].label}`}
    >
      <CategoryIcon category={category} className="size-[18px]" />
    </span>
  )
}
