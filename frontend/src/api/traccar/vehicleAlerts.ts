import type { VehicleAlert } from '../types'
import { channelsOf, isLegacyChannel, listOf } from './coverage'
import type { TraccarNotification } from './mappers'

const RANK: Record<VehicleAlert['kind'], number> = { on: 0, off: 0, byGroup: 1, global: 2 }

/**
 * Classifies the notifications visible to the user for one vehicle (no network).
 * directIds: linked to the device; groupIds: union of links over the vehicle's group chain.
 */
export function toVehicleAlerts(
  visible: TraccarNotification[],
  directIds: Set<number>,
  groupIds: Set<number>,
): VehicleAlert[] {
  const seen = new Set<number>()
  const rows: VehicleAlert[] = []
  for (const n of visible) {
    if (seen.has(n.id) || isLegacyChannel(n)) continue
    seen.add(n.id)
    const appliesToAll = n.always === true
    const linked = directIds.has(n.id)
    const byGroup = !appliesToAll && !linked && groupIds.has(n.id)
    rows.push({
      id: n.id,
      type: n.type,
      description: n.description?.trim() || undefined,
      alarms: listOf(n.attributes?.alarms),
      calendarId: n.calendarId || undefined,
      commandId: n.commandId || undefined,
      channels: channelsOf(n).filter(Boolean),
      appliesToAll,
      byGroup,
      linked,
      kind: appliesToAll ? 'global' : byGroup ? 'byGroup' : linked ? 'on' : 'off',
    })
  }
  return rows.sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.type.localeCompare(b.type) || a.id - b.id)
}
