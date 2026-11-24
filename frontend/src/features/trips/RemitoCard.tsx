import { Download, Eye, FileUp, Pencil, Trash2 } from 'lucide-react'
import { useRef } from 'react'
import { Button } from '@/components/ui/button'
import { FILE_ACCEPT } from '@/features/documents/service'
import { MAX_REMITO_FILES } from './files'
import { remitoFileUrl, type Remito, type TripStop } from './service'

interface Props {
  remito: Remito
  stops: readonly TripStop[]
  /** false renders the data and the file links only: no buttons, no inputs */
  canEdit: boolean
  busy: boolean
  onEdit: () => void
  onDelete: () => void
  onUpload: (file: File) => void
  onDeleteFile: (fileId: string) => void
}

const quantity = (n: number) => n.toLocaleString('es-AR', { maximumFractionDigits: 3 })

/** One remito: data, lines and proof files. Presentational. */
export function RemitoCard({ remito, stops, canEdit, busy, onEdit, onDelete, onUpload, onDeleteFile }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const stop = remito.stopId === null ? null : stops.find((s) => s.id === remito.stopId)
  return (
    <li className="glass space-y-2 rounded-2xl p-3 sm:p-4" aria-label={`Remito ${remito.number}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">
            {remito.number} · {remito.customer}
          </p>
          <p className="text-xs text-muted">
            {remito.destination ? `${remito.destination} · ` : ''}
            {stop ? `Parada: ${stop.name}` : 'Sin parada'}
          </p>
        </div>
        {canEdit && (
          <div className="flex gap-1">
            <Button variant="ghost" size="icon-sm" disabled={busy} onClick={onEdit} aria-label={`Editar remito ${remito.number}`} title="Editar">
              <Pencil />
            </Button>
            <Button variant="ghost" size="icon-sm" disabled={busy} onClick={onDelete} aria-label={`Eliminar remito ${remito.number}`} title="Eliminar">
              <Trash2 />
            </Button>
          </div>
        )}
      </div>
      {remito.notes && <p className="text-xs text-muted">{remito.notes}</p>}
      {remito.lines.length > 0 && (
        <ul className="space-y-0.5 text-xs">
          {remito.lines.map((l) => (
            <li key={l.id}>
              {l.product} · {quantity(l.quantity)}
              {l.unit ? ` ${l.unit}` : ''}
              {l.lot ? ` · lote ${l.lot}` : ''}
              {l.tempMin !== null && l.tempMax !== null ? ` · ${quantity(l.tempMin)} a ${quantity(l.tempMax)} °C` : ''}
            </li>
          ))}
        </ul>
      )}
      <div className="space-y-1 text-xs">
        {remito.files.length === 0 && <p className="text-faint">Sin comprobantes.</p>}
        {remito.files.map((f) => (
          <div key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 max-w-full truncate text-muted" title={f.name}>
              {f.name}
            </span>
            <a className="inline-flex items-center gap-1 font-medium text-brand hover:underline" href={remitoFileUrl(remito.id, f.id)} target="_blank" rel="noopener noreferrer">
              <Eye className="size-3.5" />
              Ver<span className="sr-only"> {f.name} (se abre en una pestaña nueva)</span>
            </a>
            <a className="inline-flex items-center gap-1 font-medium text-brand hover:underline" href={remitoFileUrl(remito.id, f.id, true)} aria-label={`Descargar ${f.name}`}>
              <Download className="size-3.5" />
              Descargar
            </a>
            {canEdit && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDeleteFile(f.id)} aria-label={`Quitar ${f.name}`}>
                Quitar
              </Button>
            )}
          </div>
        ))}
        {canEdit && (
          <div>
            <input
              ref={input}
              type="file"
              accept={FILE_ACCEPT}
              className="sr-only"
              tabIndex={-1}
              aria-label={`Comprobante del remito ${remito.number}`}
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (input.current) input.current.value = ''
                if (file) onUpload(file)
              }}
            />
            <Button variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>
              <FileUp />
              Subir comprobante
            </Button>
            <span className="ml-2 text-faint">
              {remito.files.length} de {MAX_REMITO_FILES}
            </span>
          </div>
        )}
      </div>
    </li>
  )
}
