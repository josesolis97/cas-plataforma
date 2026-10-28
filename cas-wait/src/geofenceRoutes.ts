import { parseWkt } from "./wkt";
import type { Route, RouteContext } from "./server";
import { HttpError } from "./server";
import type { UserTraccar } from "./session";
import type { WaitStore } from "./store";

export const MIN_THRESHOLD = 1;
export const MAX_THRESHOLD = 1440;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const validThreshold = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= MIN_THRESHOLD && v <= MAX_THRESHOLD;

/**
 * Geofence wait config. cas-wait only ever stores it; Traccar is read with the CALLER's cookie to decide what they may see.
 * The server has already applied: 404 unknown, CSRF, 401, readonly 403 (session flag only), id 400, fresh visibility 404.
 */
export function geofenceRoutes(store: WaitStore, user: Pick<UserTraccar, "visibleGeofences" | "geofenceArea">): Route[] {
  async function list(c: RouteContext): Promise<void> {
    const configs = store.geofenceConfigs();
    const visible = await user.visibleGeofences(c.cookie);
    c.send(200, {
      canEdit: !c.session.readonly,
      items: visible.map((g) => {
        const cfg = configs.get(g.id);
        return { geofenceId: g.id, controlled: cfg?.controlled ?? false, thresholdMin: cfg?.thresholdMin ?? null };
      }),
    });
  }

  async function save(c: RouteContext): Promise<void> {
    const geofenceId = c.targetId as number;
    const body = await c.readJson();
    if (!isRecord(body) || Object.keys(body).some((k) => k !== "controlled" && k !== "thresholdMin")) throw new HttpError(400, "invalid_body");
    if (typeof body.controlled !== "boolean") return c.send(400, { error: "invalid_controlled", field: "controlled" });
    const stored = store.geofenceConfigs().get(geofenceId);
    let thresholdMin: number | null;
    if ((body.thresholdMin === undefined || body.thresholdMin === null) && !body.controlled) {
      // Switching off needs no threshold: keep what is stored, or nothing (never invent one)
      thresholdMin = stored?.thresholdMin ?? null;
    } else if (validThreshold(body.thresholdMin)) {
      thresholdMin = body.thresholdMin;
    } else {
      return c.send(400, { error: "invalid_threshold", field: "thresholdMin" });
    }
    if (body.controlled) {
      // Only what the editor writes can be tested for containment. A geofence may always be switched OFF.
      const area = await user.geofenceArea(c.cookie, geofenceId);
      if (area === null) throw new HttpError(404, "not_found");
      if (area === "") return c.send(400, { error: "invalid_area" });
      if (!parseWkt(area).ok) return c.send(400, { error: "unsupported_shape" });
    }
    store.setGeofenceConfig({ geofenceId, controlled: body.controlled, thresholdMin, userId: c.session.id }, c.now);
    c.send(200, { geofenceId, controlled: body.controlled, thresholdMin });
  }

  return [
    { method: "GET", pattern: /^\/geofences$/, handler: list },
    { method: "PUT", pattern: /^\/geofences\/([^/]+)$/, target: { kind: "geofence", group: 1 }, handler: save },
  ];
}
