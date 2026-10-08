import { Camera } from 'lucide-react'
import { useState } from 'react'
import type { Position, Unit } from '@/api'
import { Spinner } from '@/components/Spinner'
import { formatAgo, formatDateTime } from '@/lib/format'
import { MediaThumb } from './MediaThumb'
import { MediaViewer } from './MediaViewer'
import { useUnitMedia } from './useUnitMedia'

const STRIP = 8

/** Fotos y videos de la cámara. No aparece en las unidades que nunca mandaron archivos. */
export function CameraSection({ unit, position }: { unit: Unit; position: Position | undefined }) {
  const { files, loading, days } = useUnitMedia(unit, position)
  const [open, setOpen] = useState<number | null>(null)

  if (files.length === 0) return null

  const [latest, ...rest] = files
  const photos = files.filter((f) => f.kind === 'image').length
  const videos = files.filter((f) => f.kind === 'video').length

  return (
    <section className="space-y-2.5">
      <h3 className="eyebrow flex items-center gap-1.5">
        <Camera className="size-3.5" />
        Cámara · {[photos && `${photos} foto${photos > 1 ? 's' : ''}`, videos && `${videos} video${videos > 1 ? 's' : ''}`]
          .filter(Boolean)
          .join(' · ')}
        <span className="normal-case tracking-normal text-faint">({days} días)</span>
        {loading && <Spinner className="ml-auto size-3" />}
      </h3>

      <button
        className="group relative block w-full overflow-hidden rounded-2xl border border-line text-left"
        onClick={() => setOpen(0)}
        title="Ver en pantalla completa"
      >
        <MediaThumb file={latest} className="aspect-video w-full transition-transform group-hover:scale-[1.02]" />
        <span className="data absolute inset-x-0 bottom-0 flex items-center justify-between bg-gradient-to-t from-black/85 to-transparent px-3 pb-2 pt-6 text-[11px] text-white">
          <span>Última {latest.kind === 'video' ? 'grabación' : 'foto'}</span>
          <span title={formatDateTime(latest.time)}>{formatAgo(latest.time)}</span>
        </span>
      </button>

      {rest.length > 0 && (
        <div className="grid grid-cols-4 gap-1.5">
          {rest.slice(0, STRIP).map((f, i) => {
            const more = i === STRIP - 1 && rest.length > STRIP ? rest.length - STRIP + 1 : 0
            return (
              <button
                key={f.file}
                className="relative overflow-hidden rounded-lg border border-line hover:border-line-strong"
                onClick={() => setOpen(i + 1)}
                title={formatDateTime(f.time)}
              >
                <MediaThumb file={f} className="aspect-square w-full" />
                {more > 0 && (
                  <span className="data absolute inset-0 flex items-center justify-center bg-black/65 text-sm font-semibold text-white">
                    +{more}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}

      {open !== null && (
        <MediaViewer files={files} index={open} title={unit.name} onIndexChange={setOpen} onClose={() => setOpen(null)} />
      )}
    </section>
  )
}
