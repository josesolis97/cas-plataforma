import type { Area } from "./wkt";

const EARTH_RADIUS_M = 6378137;
const toRad = (deg: number): number => (deg * Math.PI) / 180;

/** Great-circle distance in meters (haversine, R = 6378137 m). */
export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Planar ray casting. Boundary points may fall either way; no buffer is applied (bounce is absorbed by the merge). */
function inRing(ring: { lat: number; lon: number }[], lat: number, lon: number): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.lat > lat !== b.lat > lat && lon < ((b.lon - a.lon) * (lat - a.lat)) / (b.lat - a.lat) + a.lon) inside = !inside;
  }
  return inside;
}

/** Whether a position lies within the area. The circle boundary is inclusive. */
export function contains(area: Area, lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (area.shape === "circle") return haversineMeters(area.lat, area.lon, lat, lon) <= area.radiusM;
  return inRing(area.ring, lat, lon);
}

/**
 * Distance in meters from a point to the segment a-b. Uses a local equirectangular projection centered on the
 * point (x = east, y = north, meters), which is accurate enough for geofence-sized segments.
 */
export function pointToSegmentMeters(lat: number, lon: number, aLat: number, aLon: number, bLat: number, bLon: number): number {
  const kx = EARTH_RADIUS_M * Math.cos(toRad(lat));
  const ky = EARTH_RADIUS_M;
  const ax = toRad(aLon - lon) * kx;
  const ay = toRad(aLat - lat) * ky;
  const bx = toRad(bLon - lon) * kx;
  const by = toRad(bLat - lat) * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (-ax * dx + -ay * dy) / len2));
  return Math.hypot(ax + t * dx, ay + t * dy);
}

/**
 * Distance in meters from a point to an area: 0 when inside (circle edge inclusive), otherwise the distance to the
 * circle edge or to the nearest polygon edge. Infinity for non-finite input or a degenerate polygon.
 */
export function distanceToAreaMeters(area: Area, lat: number, lon: number): number {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return Infinity;
  if (area.shape === "circle") return Math.max(0, haversineMeters(area.lat, area.lon, lat, lon) - area.radiusM);
  if (area.ring.length < 3) return Infinity;
  if (inRing(area.ring, lat, lon)) return 0;
  let min = Infinity;
  for (let i = 0, j = area.ring.length - 1; i < area.ring.length; j = i++) {
    const a = area.ring[j]!;
    const b = area.ring[i]!;
    min = Math.min(min, pointToSegmentMeters(lat, lon, a.lat, a.lon, b.lat, b.lon));
  }
  return min;
}
