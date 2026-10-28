import { FileClock } from 'lucide-react'
import { Link } from 'react-router'
import { ALERTS_HREF } from './expiries'
import { useExpiries, useRolloverInvalidate } from './hooks'
import { alertLabel } from './status'

/** Header button with the number of documents close to expiring or expired. Silent when there is nothing to act on or the service is down. */
export function ExpiryIndicator() {
  const { data } = useExpiries()
  useRolloverInvalidate(data?.nextRolloverAt)
  // With data the last known count stays, even if a refresh failed (it retries by itself). Without data (loading, 401,
  // service down, malformed answer) and with a count of 0 it renders nothing: the header must not nag or break
  if (!data || data.alertCount <= 0) return null
  const label = alertLabel(data.alertCount)
  return (
    <Link
      to={ALERTS_HREF}
      aria-label={label}
      title={label}
      data-expiry-indicator
      className="relative flex size-9 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-hover hover:text-fg sm:size-8"
    >
      <FileClock className="size-4" />
      <span
        aria-hidden="true"
        className="data absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-bold leading-none text-white sm:-right-0.5 sm:-top-0.5"
      >
        {data.alertCount > 99 ? '99+' : data.alertCount}
      </span>
    </Link>
  )
}
