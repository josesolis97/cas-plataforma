/**
 * Parses the geofence areas Traccar stores as WKT. Traccar writes coordinates as "lat lon" (reversed from the
 * standard) and the CIRCLE radius in meters. Only what the editor produces is controllable: CIRCLE and
 * single-ring POLYGON. Anything else is `unsupported_shape`.
 */

export interface Point {
  lat: number;
  lon: number;
}

export type Area =
  | { shape: "circle"; lat: number; lon: number; radiusM: number }
  | { shape: "polygon"; ring: Point[] };

export type WktResult = { ok: true; area: Area } | { ok: false; reason: "unsupported_shape" };

const UNSUPPORTED: WktResult = { ok: false, reason: "unsupported_shape" };

const validPoint = (lat: number, lon: number): boolean =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

function parsePoint(text: string): Point | null {
  const parts = text.trim().split(/\s+/);
  if (parts.length !== 2) return null;
  const [lat, lon] = parts.map(Number) as [number, number];
  return validPoint(lat, lon) ? { lat, lon } : null;
}

function parseCircle(body: string): WktResult {
  const m = /^\(\s*([^(),]+),\s*([^(),]+)\)$/.exec(body);
  if (!m) return UNSUPPORTED;
  const center = parsePoint(m[1]!);
  const radiusM = Number(m[2]!.trim());
  if (!center || !Number.isFinite(radiusM) || radiusM <= 0 || m[2]!.trim() === "") return UNSUPPORTED;
  return { ok: true, area: { shape: "circle", lat: center.lat, lon: center.lon, radiusM } };
}

function parsePolygon(body: string): WktResult {
  const m = /^\(\s*\(([^()]*)\)\s*\)$/.exec(body); // exactly one ring
  if (!m) return UNSUPPORTED;
  const ring: Point[] = [];
  for (const raw of m[1]!.split(",")) {
    const p = parsePoint(raw);
    if (!p) return UNSUPPORTED;
    ring.push(p);
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (ring.length > 1 && first && last && first.lat === last.lat && first.lon === last.lon) ring.pop();
  const distinct = new Set(ring.map((p) => `${p.lat},${p.lon}`));
  if (ring.length < 3 || distinct.size < 3) return UNSUPPORTED;
  return { ok: true, area: { shape: "polygon", ring } };
}

export function parseWkt(wkt: string): WktResult {
  const text = wkt.trim();
  const m = /^([A-Za-z]+)\s*(\(.*\))$/s.exec(text);
  if (!m) return UNSUPPORTED;
  switch (m[1]!.toUpperCase()) {
    case "CIRCLE":
      return parseCircle(m[2]!);
    case "POLYGON":
      return parsePolygon(m[2]!);
    default:
      return UNSUPPORTED;
  }
}

/** Shape of a stored geofence area, or null when the parser does not support it (it can still be planned, never evaluated). */
export function classifyArea(wkt: string): "circle" | "polygon" | null {
  const r = parseWkt(wkt);
  return r.ok ? r.area.shape : null;
}
