import type { Detector } from "./detector";
import { MERGE_WINDOW_MS, derive, isNoSignal, type Wait } from "./machine";
import type { Route, RouteContext } from "./server";
import type { UserTraccar } from "./session";
import type { WaitStore } from "./store";

/** What a caller sees instead of the name of a geofence they cannot see in Traccar. */
export const HIDDEN_GEOFENCE_NAME = "Geocerca de otro cliente";

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/**
 * GET /waits/live: the open waits of the caller's units plus the ones that exited within the merge window (shown as closed
 * because the unit may still come back). Visibility follows the DEVICE (the caller's cookie); only the geofence name is
 * hidden when the geofence is not theirs. Counts are computed after that filtering and cover open waits only.
 */
export function liveRoutes(store: WaitStore, user: Pick<UserTraccar, "visibleDevices" | "visibleGeofences">, detector: Pick<Detector, "status">): Route[] {
  async function live(c: RouteContext): Promise<void> {
    const [devices, geofences] = await Promise.all([user.visibleDevices(c.cookie), user.visibleGeofences(c.cookie)]);
    const deviceName = new Map(devices.map((d) => [d.id, d.name]));
    const geofenceName = new Map(geofences.map((g) => [g.id, g.name]));
    const now = c.now.getTime();
    const cursors = store.allDevices();

    const visible = store.liveWaits(now - MERGE_WINDOW_MS).filter((w) => deviceName.has(w.deviceId));
    const item = (w: Wait) => {
      const open = w.status === "open";
      const seen = geofenceName.has(w.geofenceId);
      return {
        id: w.id,
        status: w.status,
        deviceId: w.deviceId,
        deviceName: deviceName.get(w.deviceId) as string,
        geofenceId: seen ? w.geofenceId : null,
        geofenceName: seen ? (geofenceName.get(w.geofenceId) as string) : HIDDEN_GEOFENCE_NAME,
        startedAt: iso(w.startedAt),
        sensorAt: iso(w.sensorAt),
        endedAt: iso(w.endedAt),
        waitMinutes: Math.max(0, Math.floor(derive(w, now).waitMs / 60_000)),
        thresholdMin: w.thresholdMin,
        exceeded: w.exceededAt !== null,
        phase: w.sensorAt !== null ? "operation" : "waiting",
        // "Sin señal" is about a unit that is still there; a closed wait has left
        noSignal: open && isNoSignal(cursors.get(w.deviceId)?.state.fixTime ?? null, now),
        lowConfidence: w.lowConfidence,
      };
    };
    const open = visible.filter((w) => w.status === "open");
    c.send(200, {
      asOf: c.now.toISOString(),
      // Only whether detection runs; the reason (configuration details) stays in the logs and /health
      detector: { enabled: detector.status().enabled },
      counts: { waiting: open.length, exceeded: open.filter((w) => w.exceededAt !== null).length },
      items: visible.map(item),
    });
  }

  return [{ method: "GET", pattern: /^\/waits\/live$/, handler: live }];
}
