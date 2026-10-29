import { Search } from 'lucide-react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { dayjs } from '@/lib/format'
import { presetRange, type PeriodPreset } from './period'
import { Field } from './ui'

/** Atajos de período; `format` es el del input que los recibe */
export function PeriodPresets({
  presets,
  format,
  onPick,
  now,
}: {
  presets: readonly PeriodPreset[]
  format: string
  onPick: (range: { from: string; to: string }) => void
  /** "Now" for the presets; defaults to this device's clock */
  now?: ReturnType<typeof dayjs>
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {presets.map((p) => (
        <button
          type="button"
          key={p.label}
          className="rounded-full border border-line bg-elevated px-2.5 py-1 text-xs font-medium text-muted transition-colors hover:border-brand/40 hover:text-brand"
          onClick={() => onPick(presetRange(p, format, now))}
        >
          {p.label}
        </button>
      ))}
    </div>
  )
}

/** Campos Desde/Hasta; van como hijos de la grilla del formulario de cada reporte */
export function RangeFields({
  idPrefix,
  type = 'datetime-local',
  from,
  to,
  onFrom,
  onTo,
}: {
  idPrefix: string
  type?: 'datetime-local' | 'date'
  from: string
  to: string
  onFrom: (v: string) => void
  onTo: (v: string) => void
}) {
  return (
    <>
      <Field label="Desde" htmlFor={`${idPrefix}-from`}>
        <Input id={`${idPrefix}-from`} type={type} value={from} onChange={(e) => onFrom(e.target.value)} />
      </Field>
      <Field label="Hasta" htmlFor={`${idPrefix}-to`}>
        <Input id={`${idPrefix}-to`} type={type} value={to} onChange={(e) => onTo(e.target.value)} />
      </Field>
    </>
  )
}

export function GenerateButton({ disabled, busy }: { disabled: boolean; busy: boolean }) {
  return (
    <Button type="submit" disabled={disabled || busy}>
      {busy ? <Spinner className="text-current" /> : <Search />}
      Generar
    </Button>
  )
}

export function RangeError({ message }: { message: string | null }) {
  return message ? <p className="text-xs text-red-400">{message}</p> : null
}
