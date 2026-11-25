import { Plus } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { errorText } from '@/lib/errors'
import { checkProofFile } from './files'
import { emptyRemitoForm, remitoPatch, remitoToForm, toRemitoInput } from './form'
import { useAddRemito, useDeleteRemito, useDeleteRemitoFile, usePatchRemito, useUploadRemitoFile } from './hooks'
import { RemitoCard } from './RemitoCard'
import { RemitoForm } from './RemitoForm'
import type { Remito, Trip } from './service'

/** Remitos of a trip: list, create/edit/delete and proof files. `canEdit` false (closed trip or read-only session) hides every mutation control. */
export function RemitosSection({ trip, canEdit }: { trip: Trip; canEdit: boolean }) {
  const [editing, setEditing] = useState<Remito | 'new' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const add = useAddRemito(trip.id)
  const patch = usePatchRemito()
  const remove = useDeleteRemito()
  const upload = useUploadRemitoFile()
  const removeFile = useDeleteRemitoFile()
  const saving = editing === 'new' ? add : patch
  const busy = add.isPending || patch.isPending || remove.isPending || upload.isPending || removeFile.isPending
  const settle = { onError: (e: unknown) => setProblem(errorText(e)), onSuccess: () => setProblem(null) }

  return (
    <section className="space-y-3" aria-labelledby="trip-remitos">
      <div className="flex items-center justify-between gap-2">
        <h2 id="trip-remitos" className="text-sm font-semibold">
          Remitos
        </h2>
        {canEdit && editing === null && (
          <Button size="sm" onClick={() => setEditing('new')}>
            <Plus />
            Agregar remito
          </Button>
        )}
      </div>
      {canEdit && editing !== null && (
        <div className="glass rounded-2xl p-3 sm:p-4">
          <RemitoForm
            key={editing === 'new' ? 'new' : editing.id}
            initial={editing === 'new' ? emptyRemitoForm() : remitoToForm(editing)}
            stops={trip.stops}
            busy={saving.isPending}
            error={saving.isError ? errorText(saving.error) : null}
            submitLabel={editing === 'new' ? 'Agregar remito' : 'Guardar cambios'}
            onCancel={() => setEditing(null)}
            onSubmit={(value) =>
              editing === 'new'
                ? add.mutate(toRemitoInput(value), { onSuccess: () => setEditing(null) })
                : patch.mutate({ id: editing.id, patch: remitoPatch(editing, value) }, { onSuccess: () => setEditing(null) })
            }
          />
        </div>
      )}
      {problem && (
        <p role="alert" className="text-xs text-red-400">
          {problem}
        </p>
      )}
      {trip.remitos.length === 0 ? (
        <p className="text-xs text-faint">Este viaje no tiene remitos.</p>
      ) : (
        <ul className="space-y-2">
          {trip.remitos.map((r) => (
            <RemitoCard
              key={r.id}
              remito={r}
              stops={trip.stops}
              canEdit={canEdit}
              busy={busy}
              onEdit={() => setEditing(r)}
              onDelete={() => {
                if (window.confirm(`¿Eliminar el remito ${r.number}? Se borran también sus comprobantes.`)) remove.mutate(r.id, settle)
              }}
              onUpload={(file) => {
                const invalid = checkProofFile(file, r.files.length)
                setProblem(invalid)
                if (!invalid) upload.mutate({ remitoId: r.id, file }, settle)
              }}
              onDeleteFile={(fileId) => {
                const name = r.files.find((f) => f.id === fileId)?.name ?? 'el comprobante'
                if (window.confirm(`¿Eliminar ${name}?`)) removeFile.mutate({ remitoId: r.id, fileId }, settle)
              }}
            />
          ))}
        </ul>
      )}
    </section>
  )
}
