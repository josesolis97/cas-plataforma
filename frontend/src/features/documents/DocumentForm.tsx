import { useId, useState } from 'react'
import { Shell } from '@/components/Modal'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { fieldClass, Input, Label, Select } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useCreateDocument, useUpdateDocument } from './hooks'
import { formErrors, initialForm, LIMITS, textLength, toInput, type FormState } from './form'
import type { DocView } from './service'
import { docTypeMeta, DOC_TYPES, type DocType } from './status'

interface Props {
  deviceId: number
  unitName: string
  /** Editing this document; omitted to create one */
  doc?: DocView
  /** Type preselected on create (from a "Falta cargar" row) */
  type?: DocType
  /** Types that can still be created for this device */
  availableTypes?: readonly DocType[]
  onClose: () => void
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : 'No se pudo guardar, probá de nuevo')

function Counter({ value, max }: { value: string; max: number }) {
  return (
    <p className="data text-right text-[11px] text-faint">
      {textLength(value)}/{max}
    </p>
  )
}

/** Create or edit one document. The file is handled from the document row once the document exists. */
export function DocumentForm({ deviceId, unitName, doc, type, availableTypes, onClose }: Props) {
  const id = useId()
  const [form, setForm] = useState<FormState>(() => initialForm({ doc, type }))
  const [submitted, setSubmitted] = useState(false)
  const create = useCreateDocument(deviceId)
  const update = useUpdateDocument()
  const mutation = doc ? update : create

  const busy = mutation.isPending
  const errors = formErrors(form)
  const shown = submitted ? errors : {}
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }))
  const types = doc ? [doc.type] : (availableTypes ?? DOC_TYPES.map((t) => t.type))
  const meta = docTypeMeta(form.type)
  const title = doc ? `Editar ${meta.label}` : 'Agregar documento'

  const submit = () => {
    setSubmitted(true)
    if (busy || Object.keys(errors).length) return
    const done = { onSuccess: onClose }
    if (doc) update.mutate({ id: doc.id, input: toInput(form, 'edit') }, done)
    else create.mutate(toInput(form, 'create'), done)
  }

  const err = (key: keyof typeof shown) =>
    shown[key] ? (
      <p id={`${id}-${key}-err`} role="alert" className="text-xs text-red-400">
        {shown[key]}
      </p>
    ) : null
  const invalid = (key: keyof typeof shown) => (shown[key] ? { 'aria-invalid': true, 'aria-describedby': `${id}-${key}-err` } : {})

  return (
    <Shell title={title} busy={busy} onClose={onClose}>
      <p className="-mt-2 text-xs text-muted">{unitName}</p>
      <form
        className="space-y-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-type`}>Tipo</Label>
          <Select id={`${id}-type`} value={form.type} disabled={!!doc || types.length === 1} onChange={(e) => set({ type: e.target.value as DocType })}>
            {types.map((t) => (
              <option key={t} value={t}>
                {docTypeMeta(t).label}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${id}-date`}>Vencimiento</Label>
          <Input
            id={`${id}-date`}
            type="date"
            value={form.noExpiry ? '' : form.expiresOn}
            disabled={form.noExpiry}
            onChange={(e) => set({ expiresOn: e.target.value })}
            {...invalid('expiresOn')}
          />
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 accent-[var(--color-brand)]" checked={form.noExpiry} onChange={(e) => set({ noExpiry: e.target.checked })} />
            Sin vencimiento
          </label>
          {err('expiresOn')}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`${id}-number`}>Número (opcional)</Label>
          <Input id={`${id}-number`} value={form.number} onChange={(e) => set({ number: e.target.value })} {...invalid('number')} />
          <Counter value={form.number} max={LIMITS.number} />
          {err('number')}
        </div>

        {meta.issuer && (
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-issuer`}>Emisor (opcional)</Label>
            <Input id={`${id}-issuer`} value={form.issuer} onChange={(e) => set({ issuer: e.target.value })} {...invalid('issuer')} />
            <Counter value={form.issuer} max={LIMITS.issuer} />
            {err('issuer')}
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor={`${id}-notes`}>Notas (opcional)</Label>
          <textarea
            id={`${id}-notes`}
            rows={3}
            value={form.notes}
            onChange={(e) => set({ notes: e.target.value })}
            className={cn(fieldClass, 'h-auto py-2')}
            {...invalid('notes')}
          />
          <Counter value={form.notes} max={LIMITS.notes} />
          {err('notes')}
        </div>

        {mutation.isError && (
          <p role="alert" className="text-xs text-red-400">
            {errorText(mutation.error)}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy}>
            {busy && <Spinner />}
            Guardar
          </Button>
        </div>
      </form>
    </Shell>
  )
}
