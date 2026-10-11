import { CasSymbol } from '@/components/Logo'
import { cn } from '@/lib/utils'

/** Indicador de carga con los círculos de CAS; toma el color del texto */
export function Spinner({ className }: { className?: string }) {
  return <CasSymbol animated className={cn('size-5 text-muted', className)} />
}

export function FullScreenSpinner() {
  return (
    <div className="flex h-full items-center justify-center">
      <div className="relative flex size-20 items-center justify-center">
        <span className="absolute inset-0 animate-ping rounded-full border border-cas/30" />
        <Spinner className="size-11 text-cas drop-shadow-[0_0_18px_color-mix(in_srgb,var(--color-cas)_45%,transparent)]" />
      </div>
    </div>
  )
}
