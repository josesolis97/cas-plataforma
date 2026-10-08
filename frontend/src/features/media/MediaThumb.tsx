import { AudioLines, ImageOff, Play } from 'lucide-react'
import { useState } from 'react'
import type { MediaFile } from '@/api'
import { cn } from '@/lib/utils'

/** Miniatura de un archivo: la foto en sí, o el primer cuadro del video */
export function MediaThumb({ file, className }: { file: MediaFile; className?: string }) {
  const [failed, setFailed] = useState(false)

  return (
    <div className={cn('relative overflow-hidden bg-black/60', className)}>
      {failed ? (
        <div className="flex size-full items-center justify-center text-faint [&_svg]:size-5">
          <ImageOff />
        </div>
      ) : file.kind === 'image' ? (
        <img
          src={file.url}
          alt=""
          loading="lazy"
          className="size-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : file.kind === 'video' ? (
        // #t=0.1: el navegador muestra un cuadro sin reproducir
        <video
          src={`${file.url}#t=0.1`}
          preload="metadata"
          muted
          playsInline
          className="size-full object-cover"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="flex size-full items-center justify-center text-brand [&_svg]:size-6">
          <AudioLines />
        </div>
      )}
      {file.kind === 'video' && !failed && (
        <span className="absolute inset-0 flex items-center justify-center">
          <span className="flex size-8 items-center justify-center rounded-full bg-black/60 text-white ring-1 ring-white/30 backdrop-blur [&_svg]:size-4">
            <Play className="translate-x-px fill-current" />
          </span>
        </span>
      )}
    </div>
  )
}
