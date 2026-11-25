import { Spinner } from '@/components/Spinner'
import { Button } from '@/components/ui/button'
import { errorText } from '@/lib/errors'
import { retryAction } from './closeFlow'

/** Message of a failed close, with "Reintentar" only when trying again can help (never for definitive refusals) */
export function CloseFailure({ error, busy, onRetry }: { error: unknown; busy: boolean; onRetry: () => void }) {
  if (error === null || error === undefined) return null
  return (
    <div role="alert" className="space-y-2">
      <p className="text-xs text-red-400">{errorText(error)}</p>
      {retryAction(error) !== 'none' && (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onRetry}>
          {busy && <Spinner />}
          Reintentar
        </Button>
      )}
    </div>
  )
}
