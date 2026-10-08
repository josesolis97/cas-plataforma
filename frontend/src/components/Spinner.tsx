import { LoaderCircle } from 'lucide-react'
import { cn } from '@/lib/utils'

export function Spinner({ className }: { className?: string }) {
  return <LoaderCircle className={cn('size-5 animate-spin text-muted', className)} />
}

export function FullScreenSpinner() {
  return (
    <div className="flex h-full items-center justify-center">
      <div className="relative flex size-14 items-center justify-center">
        <span className="absolute inset-0 animate-ping rounded-full border border-brand/40" />
        <Spinner className="size-7 text-brand" />
      </div>
    </div>
  )
}
