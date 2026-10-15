const TIMEOUT_MS = 15_000;
const CHUNK = 50;

export interface TraccarReaderDeps {
  fetch: typeof fetch;
  traccarUrl: string;
  /** Bearer token of the read-only technical Traccar user. */
  token: string;
}

export interface LatestPosition {
  km: number;
  /** `device` = hardware odometer, `gps` = Traccar's accumulated totalDistance. */
  source: "device" | "gps";
  positionId: number;
}

/**
 * Read-only view of Traccar. cas-odometer never writes to Traccar: this module issues GET requests only and
 * deliberately exposes no method that could write (enforced by test/nowrites.test.ts).
 */
export interface TraccarReader {
  /** Ids of the devices the technical user can see. */
  listDevices(): Promise<number[]>;
  /** Distance in km per device for the instant range `[from, to)`. Devices without data are absent. */
  summary(deviceIds: number[], from: Date, to: Date): Promise<Map<number, number>>;
  /** Odometer reading of the latest position, or null when the device has none. */
  latestPosition(deviceId: number): Promise<LatestPosition | null>;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function createTraccarReader(deps: TraccarReaderDeps): TraccarReader {
  async function get(path: string, params: [string, string][] = []): Promise<unknown[]> {
    const qs = new URLSearchParams(params).toString();
    const res = await deps.fetch(`${deps.traccarUrl}${path}${qs ? `?${qs}` : ""}`, {
      method: "GET",
      headers: { authorization: `Bearer ${deps.token}`, accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`Traccar ${path} answered ${res.status}`);
    const body: unknown = await res.json();
    if (!Array.isArray(body)) throw new Error(`Traccar ${path} returned an unexpected payload`);
    return body;
  }

  return {
    async listDevices() {
      const list = await get("/api/devices");
      return (list as Record<string, unknown>[]).map((d) => num(d?.id)).filter((id): id is number => id !== null);
    },

    async summary(deviceIds, from, to) {
      const out = new Map<number, number>();
      for (let i = 0; i < deviceIds.length; i += CHUNK) {
        const params: [string, string][] = deviceIds.slice(i, i + CHUNK).map((id) => ["deviceId", String(id)]);
        params.push(["from", from.toISOString()], ["to", to.toISOString()], ["daily", "false"]);
        for (const row of (await get("/api/reports/summary", params)) as Record<string, unknown>[]) {
          const id = num(row?.deviceId);
          const meters = num(row?.distance);
          if (id !== null && meters !== null) out.set(id, meters / 1000);
        }
      }
      return out;
    },

    async latestPosition(deviceId) {
      const list = (await get("/api/positions", [["deviceId", String(deviceId)]])) as Record<string, unknown>[];
      const p = list[list.length - 1];
      const id = num(p?.id);
      if (id === null) return null;
      const attrs = (p?.attributes ?? {}) as Record<string, unknown>;
      const odometer = num(attrs.odometer);
      const meters = odometer ?? num(attrs.totalDistance);
      if (meters === null) return null;
      return { km: meters / 1000, source: odometer !== null ? "device" : "gps", positionId: id };
    },
  };
}
