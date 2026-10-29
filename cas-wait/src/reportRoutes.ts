import { HIDDEN_GEOFENCE_NAME } from "./liveRoutes";
import { addDays, assertLocalDate, localMidnight } from "./localdate";
import { derive, type Wait } from "./machine";
import { HttpError, parseId, type Route, type RouteContext } from "./server";
import type { UserTraccar } from "./session";
import type { WaitStore } from "./store";

/** The report is capped in rows and in days; view and exports share the same capped result. */
export const MAX_REPORT_ROWS = 5000;
export const MAX_REPORT_DAYS = 92;

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());
const minutes = (ms: number): number => Math.max(0, Math.floor(ms / 60_000));

function dateParam(url: URL, name: "from" | "to"): string {
  const raw = url.searchParams.get(name) ?? "";
  try {
    assertLocalDate(raw);
  } catch {
    throw new HttpError(400, "invalid_date");
  }
  return raw;
}

/** `?k=1&k=2` and `?k=1,2` both work. Absent means no filter (null). */
function idList(url: URL, name: string): number[] | null {
  const values = url.searchParams.getAll(name);
  if (values.length === 0) return null;
  return [...new Set(values.flatMap((v) => v.split(",")).map(parseId))];
}

function flag(url: URL, name: string): boolean {
  const raw = url.searchParams.get(name);
  if (raw === null || raw === "0" || raw === "false") return false;
  if (raw === "1" || raw === "true") return true;
  throw new HttpError(400, "invalid_filter");
}

/**
 * GET /waits: closed and open waits of the caller's units whose ENTRY falls on a Buenos Aires day inside [from, to]
 * (at most 92 days), newest entry first, capped at 5000 rows. Visibility follows the DEVICE (the caller's cookie) and is
 * applied before the cap; an invisible geofence only loses its name. Filtering by an id the caller cannot see yields
 * nothing, the same as a missing one.
 */
export function reportRoutes(store: WaitStore, user: Pick<UserTraccar, "visibleDevices" | "visibleGeofences">, tz: string): Route[] {
  async function report(c: RouteContext): Promise<void> {
    const from = dateParam(c.url, "from");
    const to = dateParam(c.url, "to");
    if (from > to) throw new HttpError(400, "invalid_range");
    if (addDays(from, MAX_REPORT_DAYS - 1) < to) throw new HttpError(400, "range_too_large");
    const wantedDevices = idList(c.url, "deviceId");
    const wantedGeofences = idList(c.url, "geofenceId");
    const exceededOnly = flag(c.url, "exceeded");
    const sinOperacionOnly = flag(c.url, "sinOperacion");

    const [devices, geofences] = await Promise.all([user.visibleDevices(c.cookie), user.visibleGeofences(c.cookie)]);
    const deviceName = new Map(devices.map((d) => [d.id, d.name]));
    const geofenceName = new Map(geofences.map((g) => [g.id, g.name]));

    const waits = store.reportWaits({
      fromIso: localMidnight(from, tz).toISOString(),
      toIso: localMidnight(addDays(to, 1), tz).toISOString(),
      deviceIds: [...deviceName.keys()].filter((id) => !wantedDevices || wantedDevices.includes(id)),
      geofenceIds: wantedGeofences ? wantedGeofences.filter((id) => geofenceName.has(id)) : null,
      exceededOnly,
      sinOperacionOnly,
      // One more than the cap tells us whether something was cut
      limit: MAX_REPORT_ROWS + 1,
    });
    const now = c.now.getTime();
    const row = (w: Wait) => {
      const d = derive(w, now);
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
        waitMinutes: minutes(d.waitMs),
        operationMinutes: d.operationMs === null ? null : minutes(d.operationMs),
        thresholdMin: w.thresholdMin,
        exceeded: w.exceededAt !== null,
        sinOperacion: w.sinOperacion,
        lowConfidence: w.lowConfidence,
        endReason: w.endReason,
      };
    };
    c.send(200, { truncated: waits.length > MAX_REPORT_ROWS, items: waits.slice(0, MAX_REPORT_ROWS).map(row) });
  }

  return [{ method: "GET", pattern: /^\/waits$/, handler: report }];
}
