import { Plus, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { fieldClass, Input, Label } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { emptyLine, MAX_LINES, stopChoices, validateRemito, type FormErrors, type LineForm, type RemitoForm as RemitoValues } from './form'
import type { TripStop } from './service'

interface FieldsProps {
  value: RemitoValues
  errors: FormErrors
  stops: readonly TripStop[]
  busy: boolean
  onChange: (next: RemitoValues) => void
}

/** Inputs of a remito, with the message of each invalid field under it. Presentational: the parent owns the values. */
export function RemitoFields({ value, errors, stops, busy, onChange }: FieldsProps) {
  const id = useId()
  const set = (patch: Partial<RemitoValues>) => onChange({ ...value, ...patch })
  const setLine = (i: number, patch: Partial<LineForm>) => set({ lines: value.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) })
  const err = (key: string) =>
    errors[key] ? (
      <p id={`${id}-${key}-err`} role="alert" className="text-xs text-red-400">
        {errors[key]}
      </p>
    ) : null
  const bad = (key: string) => (errors[key] ? { 'aria-invalid': true, 'aria-describedby': `${id}-${key}-err` } : {})

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`${id}-number`}>Número</Label>
          <Input id={`${id}-number`} value={value.number} disabled={busy} onChange={(e) => set({ number: e.target.value })} {...bad('number')} />
          {err('number')}
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-customer`}>Cliente</Label>
          <Input id={`${id}-customer`} value={value.customer} disabled={busy} onChange={(e) => set({ customer: e.target.value })} {...bad('customer')} />
          {err('customer')}
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-destination`}>Destino (opcional)</Label>
          <Input id={`${id}-destination`} value={value.destination} disabled={busy} onChange={(e) => set({ destination: e.target.value })} {...bad('destination')} />
          {err('destination')}
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-stop`}>Parada</Label>
          <select
            id={`${id}-stop`}
            className={fieldClass}
            value={value.stopId === null ? '' : String(value.stopId)}
            disabled={busy}
            onChange={(e) => set({ stopId: e.target.value === '' ? null : Number(e.target.value) })}
          >
            {stopChoices(stops).map((c) => (
              <option key={c.value} value={c.value}>
                {c.label}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-notes`}>Notas (opcional)</Label>
        <textarea id={`${id}-notes`} rows={2} value={value.notes} disabled={busy} onChange={(e) => set({ notes: e.target.value })} className={cn(fieldClass, 'h-auto py-2')} {...bad('notes')} />
        {err('notes')}
      </div>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Líneas</legend>
        {err('lines')}
        {value.lines.length === 0 && <p className="text-xs text-faint">Sin líneas.</p>}
        {value.lines.map((l, i) => (
          <div key={i} className="space-y-2 rounded-xl border border-line bg-elevated p-2" role="group" aria-label={`Línea ${i + 1}`}>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="col-span-2 space-y-1">
                <Label htmlFor={`${id}-l${i}-product`}>Producto</Label>
                <Input id={`${id}-l${i}-product`} value={l.product} disabled={busy} onChange={(e) => setLine(i, { product: e.target.value })} {...bad(`lines[${i}].product`)} />
                {err(`lines[${i}].product`)}
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-l${i}-quantity`}>Cantidad</Label>
                <Input id={`${id}-l${i}-quantity`} inputMode="decimal" value={l.quantity} disabled={busy} onChange={(e) => setLine(i, { quantity: e.target.value })} {...bad(`lines[${i}].quantity`)} />
                {err(`lines[${i}].quantity`)}
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-l${i}-unit`}>Unidad</Label>
                <Input id={`${id}-l${i}-unit`} value={l.unit} disabled={busy} onChange={(e) => setLine(i, { unit: e.target.value })} {...bad(`lines[${i}].unit`)} />
                {err(`lines[${i}].unit`)}
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-l${i}-lot`}>Lote</Label>
                <Input id={`${id}-l${i}-lot`} value={l.lot} disabled={busy} onChange={(e) => setLine(i, { lot: e.target.value })} {...bad(`lines[${i}].lot`)} />
                {err(`lines[${i}].lot`)}
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-l${i}-tmin`}>Temp. mín. °C</Label>
                <Input id={`${id}-l${i}-tmin`} inputMode="decimal" value={l.tempMin} disabled={busy} onChange={(e) => setLine(i, { tempMin: e.target.value })} {...bad(`lines[${i}].tempMin`)} />
                {err(`lines[${i}].tempMin`)}
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${id}-l${i}-tmax`}>Temp. máx. °C</Label>
                <Input id={`${id}-l${i}-tmax`} inputMode="decimal" value={l.tempMax} disabled={busy} onChange={(e) => setLine(i, { tempMax: e.target.value })} {...bad(`lines[${i}].tempMax`)} />
                {err(`lines[${i}].tempMax`)}
              </div>
            </div>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => set({ lines: value.lines.filter((_, j) => j !== i) })}>
              <Trash2 />
              Quitar línea
            </Button>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" disabled={busy || value.lines.length >= MAX_LINES} onClick={() => set({ lines: [...value.lines, emptyLine()] })}>
          <Plus />
          Agregar línea
        </Button>
      </fieldset>
    </div>
  )
}

interface FormProps {
  initial: RemitoValues
  stops: readonly TripStop[]
  busy: boolean
  /** Message of a failed save (server side) */
  error: string | null
  submitLabel: string
  onSubmit: (value: RemitoValues) => void
  onCancel: () => void
}

/** Create/edit form: validates on submit and only calls `onSubmit` with a valid remito */
export function RemitoForm({ initial, stops, busy, error, submitLabel, onSubmit, onCancel }: FormProps) {
  const [value, setValue] = useState(initial)
  const [errors, setErrors] = useState<FormErrors>({})
  return (
    <form
      className="space-y-3"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        const found = validateRemito(value)
        setErrors(found)
        if (!busy && Object.keys(found).length === 0) onSubmit(value)
      }}
    >
      <RemitoFields value={value} errors={errors} stops={stops} busy={busy} onChange={setValue} />
      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>
          Cancelar
        </Button>
        <Button type="submit" disabled={busy}>
          {busy && <Spinner />}
          {submitLabel}
        </Button>
      </div>
    </form>
  )
}
