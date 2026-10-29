import { useState, type FormEvent } from 'react'
import type { Unit } from '@/api'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { Input, Label, Select } from '@/components/ui/input'
import { useSession } from '@/features/auth/hooks'
import { errorText } from '@/lib/errors'
import { useClearSensor, useReportedAttributes, useSaveSensor, useUnitSensor } from './hooks'
import { DEFAULT_MODE, formOf, keepsInvalidFixes, MODE_HINT, MODE_LABEL, pickable, pickAttribute, sample, toInput, typeOf, type SensorForm } from './sensorForm'
import type { ReportedAttribute, SensorInput, SensorMode } from './service'

export const SENSOR_TITLE = 'Sensor de operación'
export const SENSOR_INTRO = 'La espera termina cuando este sensor se activa. Sin sensor, se mide el tiempo total en la geocerca.'
export const SENSOR_GPS_NOTE = 'Si la unidad no tiene señal GPS al abrir, Traccar descarta esa posición y la apertura puede no registrarse.'
export const SENSOR_FILTER_HINT =
  'No encontramos filter.invalid = false en esta unidad. Si está definido en el grupo o en el servidor, podés ignorar este aviso.'
const OTHER = '__other__'

/** Per-unit operation sensor. Administrators only: everybody else gets nothing, not even a disabled form. */
export function UnitSensorSection({ unit }: { unit: Unit }) {
  const session = useSession().data
  if (!session?.admin) return null
  return <SensorEditor unit={unit} canWrite={!session.readonly} />
}

function SensorEditor({ unit, canWrite }: { unit: Unit; canWrite: boolean }) {
  const sensor = useUnitSensor(unit.id)
  const reported = useReportedAttributes(unit.id)
  if (sensor.isPending) return <Spinner className="size-4" />
  if (sensor.isError) return <p role="alert" className="text-sm text-red-400">{errorText(sensor.error)}</p>
  // Keyed by the saved sensor, so the form starts again from what was saved after a save or a clear
  const saved = sensor.data
  return (
    <SensorForm
      key={JSON.stringify(saved)}
      unit={unit}
      saved={saved}
      attrs={reported.data ?? []}
      attrsLoading={reported.isPending}
      attrsError={reported.isError ? errorText(reported.error) : null}
      canWrite={canWrite}
    />
  )
}

interface FormProps {
  unit: Unit
  saved: SensorInput | null
  attrs: ReportedAttribute[]
  attrsLoading: boolean
  attrsError: string | null
  canWrite: boolean
}

function SensorForm({ unit, saved, attrs, attrsLoading, attrsError, canWrite }: FormProps) {
  const [form, setForm] = useState<SensorForm>(() => formOf(saved))
  // A key typed by hand, or a saved one the unit does not report right now
  const [custom, setCustom] = useState(saved !== null)
  const [problem, setProblem] = useState<{ field: 'key' | 'value'; message: string } | null>(null)
  const save = useSaveSensor(unit.id)
  const clear = useClearSensor(unit.id)
  const busy = save.isPending || clear.isPending
  const known = attrs.some((a) => a.key === form.key)
  const typed = custom && !known
  const type = typeOf(form.key, attrs)
  const disabled = !canWrite || busy

  const change = (patch: Partial<SensorForm>) => {
    setForm((f) => ({ ...f, ...patch }))
    setProblem(null)
    save.reset()
  }
  const pick = (key: string) => {
    setProblem(null)
    save.reset()
    if (key === OTHER) {
      setCustom(true)
      setForm((f) => ({ ...f, key: '', value: '' }))
      return
    }
    setCustom(false)
    setForm((f) => pickAttribute(f, key, attrs))
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const r = toInput(form, attrs)
    if (!r.ok) return setProblem({ field: r.field, message: r.message })
    setProblem(null)
    save.mutate(r.input)
  }

  const selected = typed ? OTHER : known ? form.key : ''
  const current = attrs.find((a) => a.key === form.key)

  return (
    <form onSubmit={submit} className="space-y-3" aria-label={SENSOR_TITLE}>
      <p className="text-xs text-muted">{SENSOR_INTRO}</p>
      {saved && (
        <p className="text-xs" data-testid="sensor-saved">
          <span className="text-muted">Configurado: </span>
          <span className="font-medium">
            {saved.attributeKey} · {MODE_LABEL[saved.mode]} · {String(saved.value)}
          </span>
        </p>
      )}

      <div className="space-y-1.5">
        <Label htmlFor="sensor-attr">Atributo</Label>
        {attrsLoading ? (
          <Spinner className="size-3.5" />
        ) : (
          <Select id="sensor-attr" value={selected} disabled={disabled} onChange={(e) => pick(e.target.value)} aria-invalid={problem?.field === 'key' ? true : undefined}>
            <option value="" disabled>
              Elegí un atributo
            </option>
            {attrs.map((a) => (
              <option key={a.key} value={a.key} disabled={!pickable(a, form.mode)} title={pickable(a, form.mode) ? undefined : 'El valor es demasiado largo para usarlo con "Cuando es igual a"'}>
                {a.key} (ahora: {sample(a.value, a.truncated)})
              </option>
            ))}
            <option value={OTHER}>Otro…</option>
          </Select>
        )}
        {attrsError && (
          <p role="status" className="text-xs text-muted">
            No pudimos leer los atributos de la unidad ({attrsError}). Podés escribir la clave a mano.
          </p>
        )}
        {!attrsLoading && !attrsError && attrs.length === 0 && <p className="text-xs text-muted">La unidad no informa atributos todavía. Podés escribir la clave a mano.</p>}
        {(typed || (!attrsLoading && attrs.length === 0)) && (
          <Input aria-label="Clave del atributo" placeholder="in1" value={form.key} disabled={disabled} onChange={(e) => change({ key: e.target.value })} />
        )}
        {problem?.field === 'key' && <p role="alert" className="text-xs text-red-400">{problem.message}</p>}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="sensor-mode">Condición</Label>
        <Select id="sensor-mode" value={form.mode} disabled={disabled} onChange={(e) => change({ mode: e.target.value as SensorMode })}>
          <option value={DEFAULT_MODE}>{MODE_LABEL[DEFAULT_MODE]} (recomendado)</option>
          <option value="equals">{MODE_LABEL.equals}</option>
        </Select>
        <p className="text-xs text-muted">{MODE_HINT[form.mode]}</p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="sensor-value">Valor</Label>
        {type === 'boolean' ? (
          <Select id="sensor-value" value={form.value} disabled={disabled} onChange={(e) => change({ value: e.target.value })}>
            <option value="" disabled>
              Elegí un valor
            </option>
            <option value="true">Verdadero (true)</option>
            <option value="false">Falso (false)</option>
          </Select>
        ) : (
          <Input id="sensor-value" value={form.value} disabled={disabled} inputMode={type === 'number' ? 'decimal' : undefined} placeholder={type === 'number' ? '1' : 'true'} onChange={(e) => change({ value: e.target.value })} aria-invalid={problem?.field === 'value' ? true : undefined} />
        )}
        {current && typeof current.value === 'boolean' && (
          <p className="text-xs text-muted">Valor actual: {String(current.value)}. Se sugiere el contrario para detectar el cambio.</p>
        )}
        {problem?.field === 'value' && <p role="alert" className="text-xs text-red-400">{problem.message}</p>}
      </div>

      <p className="text-xs text-muted">{SENSOR_GPS_NOTE}</p>
      {!keepsInvalidFixes(unit.attributes) && (
        <p role="status" data-testid="filter-invalid-hint" className="text-xs text-muted">
          {SENSOR_FILTER_HINT}
        </p>
      )}
      <p className="text-xs text-muted">Los cambios se aplican a las posiciones nuevas; las esperas abiertas no se modifican.</p>

      {!canWrite && <p className="text-xs text-muted">Tu usuario es de solo lectura.</p>}
      {save.isError && <p role="alert" className="text-xs text-red-400">{errorText(save.error)}</p>}
      {clear.isError && <p role="alert" className="text-xs text-red-400">{errorText(clear.error)}</p>}
      {save.isSuccess && <p role="status" className="text-xs text-brand">Sensor guardado</p>}

      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={disabled}>
          {save.isPending ? 'Guardando…' : 'Guardar'}
        </Button>
        {saved && (
          <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => clear.mutate()}>
            Quitar sensor
          </Button>
        )}
      </div>
    </form>
  )
}
