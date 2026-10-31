import type { LiveSocketStatus, PlatformApi } from '@/api'
import { useLive } from '@/stores/live'

/**
 * Re-fetches units and latest positions and merges them into the store. It goes through `apply`
 * (newer time wins) and not `setInitial`, so a fresher position that arrived by socket is never overwritten.
 */
export async function refreshLive(source: Pick<PlatformApi, 'getUnits' | 'getLatestPositions'>) {
  try {
    const [units, positions] = await Promise.all([source.getUnits(), source.getLatestPositions()])
    useLive.getState().apply({ units, positions })
  } catch {
    // The next tick or reconnect tries again
  }
}

/**
 * Status handler that calls `refresh` when the socket opens again after having dropped: whatever was
 * published while it was down is lost, so the state is rebuilt from the REST API. The first open is skipped
 * because the initial load has just fetched everything.
 */
export function createReopenRefresher(refresh: () => void) {
  let dropped = false
  return (status: LiveSocketStatus) => {
    if (status === 'closed') dropped = true
    else if (status === 'open' && dropped) {
      dropped = false
      refresh()
    }
  }
}
