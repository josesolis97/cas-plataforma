import { Hourglass } from 'lucide-react'
import { Link } from 'react-router'
import { useLiveWaits } from './hooks'
import { waitAlertLabel } from './liveView'

export const WAITS_HREF = '/esperando?over=1'

/** Header button with the number of OPEN waits over their limit. Silent when there are none, while loading and when the service is down. */
export function WaitIndicator() {
  const { data } = useLiveWaits()
  // With data the last known count stays, even if a refresh failed (it retries by itself). Without data (loading, 401,
  // service down, malformed answer) and with a count of 0 it renders nothing: the header must not nag or break
  const count = data?.counts.exceeded ?? 0
  if (count <= 0) return null
  const label = waitAlertLabel(count)
  return (
    <Link
      to={WAITS_HREF}
      aria-label={label}
      title={label}
      data-wait-indicator
      className="relative flex size-9 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg sm:size-8"
    >
      <Hourglass className="size-4" />
      <span
        aria-hidden="true"
        className="data absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-none text-white sm:-right-0.5 sm:-top-0.5"
      >
        {count > 99 ? '99+' : count}
      </span>
    </Link>
  )
}
