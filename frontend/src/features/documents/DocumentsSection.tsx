import { Download, Eye, FileUp, Pencil, Plus, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import type { Unit } from '@/api'
import { Shell } from '@/components/Modal'
import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { errorText } from '@/lib/errors'
import { DocumentForm } from './DocumentForm'
import { useDeleteDocument, useDeleteFile, useDeviceDocuments, useRolloverInvalidate, useUploadFile } from './hooks'
import { FILE_ACCEPT, fileUrl, validateFile, type DocView } from './service'
import { StatusBadge } from './StatusBadge'
import { daysText, docTypeMeta, DOC_TYPES, formatExpiry, type DocType } from './status'

const LIMITS_HINT = 'PDF, JPG o PNG · hasta 10 MB'

type Dialog = { kind: 'add'; type: DocType } | { kind: 'edit'; doc: DocView } | { kind: 'delete'; doc: DocView } | null

/** Documents (VTV, Seguro, ANMAT) of one vehicle with their status. Writers manage them; everyone else only reads. */
export function DocumentsSection({ unit }: { unit: Unit }) {
  const q = useDeviceDocuments(unit.id)
  useRolloverInvalidate(q.data?.nextRolloverAt)
  const [dialog, setDialog] = useState<Dialog>(null)

  if (q.isError) {
    return (
      <p role="alert" className="text-xs text-red-400">
        {errorText(q.error)}{' '}
        <button type="button" className="font-medium text-brand hover:underline" onClick={() => void q.refetch()}>
          Reintentar
        </button>
      </p>
    )
  }
  if (q.isPending) return <Spinner className="size-3.5" />

  const { documents, missingTypes, canEdit } = q.data
  const byType = new Map(documents.map((d) => [d.type, d]))
  const close = () => setDialog(null)

  return (
    <div className="space-y-2">
      <ul className="space-y-2">
        {DOC_TYPES.map(({ type }) => {
          const doc = byType.get(type)
          return doc ? (
            <DocRow key={type} doc={doc} canEdit={canEdit} onEdit={() => setDialog({ kind: 'edit', doc })} onDelete={() => setDialog({ kind: 'delete', doc })} />
          ) : (
            <MissingRow key={type} type={type} canAdd={canEdit && missingTypes.includes(type)} onAdd={() => setDialog({ kind: 'add', type })} />
          )
        })}
      </ul>
      {canEdit && <p className="text-[11px] text-faint">Archivos: {LIMITS_HINT}</p>}
      {dialog?.kind === 'add' && <DocumentForm deviceId={unit.id} unitName={unit.name} type={dialog.type} availableTypes={missingTypes} onClose={close} />}
      {dialog?.kind === 'edit' && <DocumentForm deviceId={unit.id} unitName={unit.name} doc={dialog.doc} onClose={close} />}
      {dialog?.kind === 'delete' && <DeleteDialog doc={dialog.doc} onClose={close} />}
    </div>
  )
}

function MissingRow({ type, canAdd, onAdd }: { type: DocType; canAdd: boolean; onAdd: () => void }) {
  const label = docTypeMeta(type).label
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-elevated p-2.5" aria-label={label}>
      <span className="min-w-0 flex-1 text-sm font-semibold">{label}</span>
      <StatusBadge status="missing" />
      {canAdd && (
        <Button variant="outline" size="sm" onClick={onAdd} aria-label={`Agregar ${label}`}>
          <Plus />
          Agregar
        </Button>
      )}
    </li>
  )
}

function DocRow({ doc, canEdit, onEdit, onDelete }: { doc: DocView; canEdit: boolean; onEdit: () => void; onDelete: () => void }) {
  const label = docTypeMeta(doc.type).label
  const days = daysText(doc.daysLeft)
  return (
    <li className="rounded-xl border border-line bg-elevated p-2.5" aria-label={label}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-sm font-semibold">{label}</span>
        <StatusBadge status={doc.status} />
      </div>
      {days && <p className="data mt-1 text-xs text-muted">{days}</p>}
      <dl className="mt-1 space-y-0.5 text-xs">
        {doc.expiresOn && <Field name="Vencimiento">{formatExpiry(doc.expiresOn)}</Field>}
        {doc.number && <Field name="Número">{doc.number}</Field>}
        {doc.issuer && <Field name="Emisor">{doc.issuer}</Field>}
        {doc.notes && <Field name="Notas">{doc.notes}</Field>}
      </dl>
      {/* A new key per document and stored file drops a stale upload or removal message */}
      <FileLine key={`${doc.id}:${doc.file?.uploadedAt ?? ''}`} doc={doc} canEdit={canEdit} />
      {canEdit && (
        <div className="mt-2 flex justify-end gap-0.5">
          <Button variant="ghost" size="icon-sm" onClick={onEdit} title={`Editar ${label}`} aria-label={`Editar ${label}`}>
            <Pencil />
          </Button>
          <Button variant="ghost" size="icon-sm" onClick={onDelete} title={`Eliminar ${label}`} aria-label={`Eliminar ${label}`}>
            <Trash2 />
          </Button>
        </div>
      )}
    </li>
  )
}

function Field({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-1.5">
      <dt className="shrink-0 text-muted">{name}:</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  )
}

function FileLine({ doc, canEdit }: { doc: DocView; canEdit: boolean }) {
  const label = docTypeMeta(doc.type).label
  const input = useRef<HTMLInputElement>(null)
  const upload = useUploadFile()
  const remove = useDeleteFile()
  const [problem, setProblem] = useState<string | null>(null)
  const busy = upload.isPending || remove.isPending

  const pick = (file: File | undefined) => {
    if (input.current) input.current.value = ''
    if (!file) return
    const invalid = validateFile(file)
    setProblem(invalid)
    if (!invalid) upload.mutate({ id: doc.id, file }, { onError: (e) => setProblem(errorText(e)), onSuccess: () => setProblem(null) })
  }

  return (
    <div className="mt-2 space-y-1.5 text-xs">
      {doc.file ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0 max-w-full truncate text-muted" title={doc.file.name}>
            {doc.file.name}
          </span>
          <a className="inline-flex items-center gap-1 font-medium text-brand hover:underline" href={fileUrl(doc.id)} target="_blank" rel="noopener noreferrer">
            <Eye className="size-3.5" />
            Ver<span className="sr-only"> archivo de {label} (se abre en una pestaña nueva)</span>
          </a>
          <a className="inline-flex items-center gap-1 font-medium text-brand hover:underline" href={fileUrl(doc.id, true)} aria-label={`Descargar archivo de ${label}`}>
            <Download className="size-3.5" />
            Descargar
          </a>
        </div>
      ) : (
        !canEdit && <p className="text-faint">Sin archivo</p>
      )}
      {canEdit && (
        <div className="flex flex-wrap items-center gap-2">
          <input ref={input} type="file" accept={FILE_ACCEPT} className="sr-only" tabIndex={-1} aria-label={`Archivo de ${label}`} onChange={(e) => pick(e.target.files?.[0])} />
          <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>
            {upload.isPending ? <Spinner /> : <FileUp />}
            {doc.file ? 'Reemplazar archivo' : 'Subir archivo'}
          </Button>
          {doc.file && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => remove.mutate(doc.id, { onError: (e) => setProblem(errorText(e)), onSuccess: () => setProblem(null) })}
            >
              Quitar archivo
            </Button>
          )}
        </div>
      )}
      {problem && (
        <p role="alert" className="text-red-400">
          {problem}
        </p>
      )}
    </div>
  )
}

function DeleteDialog({ doc, onClose }: { doc: DocView; onClose: () => void }) {
  const remove = useDeleteDocument()
  const busy = remove.isPending
  const label = docTypeMeta(doc.type).label
  return (
    <Shell title={`Eliminar ${label}`} busy={busy} onClose={onClose} describedBy="delete-doc-desc">
      <p id="delete-doc-desc" className="text-sm text-muted">
        Se elimina el documento{doc.file ? ' y su archivo' : ''}. No se puede deshacer.
      </p>
      {remove.isError && (
        <p role="alert" className="text-xs text-red-400">
          {errorText(remove.error)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
          Cancelar
        </Button>
        <Button type="button" disabled={busy} onClick={() => remove.mutate(doc.id, { onSuccess: onClose })}>
          {busy && <Spinner />}
          Eliminar
        </Button>
      </div>
    </Shell>
  )
}
