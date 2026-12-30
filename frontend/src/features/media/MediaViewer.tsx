import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react'
import { useEffect } from 'react'
import { createPortal } from 'react-dom'
import type { MediaFile } from '@/api'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/Spinner'
import { formatDateTime } from '@/lib/format'
import { playableFile } from '@/lib/media'
import { MediaThumb } from './MediaThumb'
import { useVideoSource } from './useVideoSource'

const KIND_LABEL = { image: 'Foto', video: 'Video', audio: 'Audio' } as const

interface Props {
  files: MediaFile[]
  index: number
  title: string
  onIndexChange: (index: number) => void
  onClose: () => void
}

/** Visor a pantalla completa. Flechas del teclado para navegar, Esc para cerrar. */
export function MediaViewer({ files, index, title, onIndexChange, onClose }: Props) {
  const file = files[index]
  const hasPrev = index > 0
  const hasNext = index < files.length - 1

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
      // La lista va del más nuevo al más viejo: izquierda = más viejo
      else if (e.key === 'ArrowLeft' && hasNext) onIndexChange(index + 1)
      else if (e.key === 'ArrowRight' && hasPrev) onIndexChange(index - 1)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [index, hasPrev, hasNext, onIndexChange, onClose])

  if (!file) return null

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex animate-fade-in flex-col bg-black/90 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`${KIND_LABEL[file.kind]} de ${title}`}
    >
      <header className="flex items-center gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate text-sm font-semibold">{title}</div>
          <div className="data text-[11px] text-muted">
            {KIND_LABEL[file.kind]} · {formatDateTime(file.time)} · {index + 1} de {files.length}
          </div>
        </div>
        <a
          href={file.url}
          download={playableFile(file.file).split('/').pop()}
          className="inline-flex h-8 items-center gap-2 rounded-lg border border-line bg-elevated px-3 text-xs font-medium hover:border-line-strong hover:bg-hover [&_svg]:size-4"
        >
          <Download />
          Descargar
        </a>
        <Button variant="ghost" size="icon-sm" onClick={onClose} title="Cerrar (Esc)">
          <X />
        </Button>
      </header>

      <div className="relative flex min-h-0 flex-1 items-center justify-center p-4" onClick={onClose}>
        <div className="flex max-h-full max-w-full items-center justify-center" onClick={(e) => e.stopPropagation()}>
          {file.kind === 'image' ? (
            <img src={file.url} alt="" className="max-h-[calc(100dvh-11rem)] max-w-full rounded-lg object-contain" />
          ) : file.kind === 'video' ? (
            <VideoPlayer key={file.url} file={file} />
          ) : (
            <audio key={file.url} src={file.url} controls autoPlay className="w-80 max-w-full" />
          )}
        </div>
        {hasNext && (
          <NavButton side="left" title="Anterior (←)" onClick={() => onIndexChange(index + 1)}>
            <ChevronLeft />
          </NavButton>
        )}
        {hasPrev && (
          <NavButton side="right" title="Siguiente (→)" onClick={() => onIndexChange(index - 1)}>
            <ChevronRight />
          </NavButton>
        )}
      </div>

      {files.length > 1 && (
        <div className="flex gap-2 overflow-x-auto border-t border-line px-4 py-3">
          {files.map((f, i) => (
            <button
              key={f.file}
              onClick={() => onIndexChange(i)}
              className={
                i === index
                  ? 'shrink-0 rounded-md ring-2 ring-brand'
                  : 'shrink-0 rounded-md opacity-60 ring-1 ring-line transition-opacity hover:opacity-100'
              }
            >
              <MediaThumb file={f} className="h-12 w-16 rounded-md" />
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body,
  )
}

function VideoPlayer({ file }: { file: MediaFile }) {
  const video = useVideoSource(file)

  if (video.converting || video.failed) {
    return (
      <p className="flex items-center gap-2 text-sm text-white">
        {video.converting && <Spinner className="size-4" />}
        {video.converting ? 'Preparando el video, puede tardar un par de minutos…' : 'No se pudo abrir el video'}
      </p>
    )
  }

  return (
    <video
      src={video.src}
      controls
      autoPlay
      playsInline
      onError={video.onError}
      className="max-h-[calc(100dvh-11rem)] max-w-full rounded-lg bg-black"
    />
  )
}

function NavButton({
  side,
  title,
  onClick,
  children,
}: {
  side: 'left' | 'right'
  title: string
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      title={title}
      onClick={(e) => {
        e.stopPropagation()
        onClick()
      }}
      className={`absolute top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full border border-line-strong bg-black/50 text-white backdrop-blur hover:bg-black/80 [&_svg]:size-5 ${side === 'left' ? 'left-3' : 'right-3'}`}
    >
      {children}
    </button>
  )
}
