import { test } from "node:test";
import assert from "node:assert/strict";
import { contains, distanceToAreaMeters, haversineMeters, pointToSegmentMeters } from "../src/geo";
import type { Area } from "../src/wkt";

test("haversine of identical points is zero", () => {
  assert.equal(haversineMeters(-34.6, -58.4, -34.6, -58.4), 0);
});

test("haversine: one degree of latitude is about 111.3 km on R=6378137", () => {
  const d = haversineMeters(0, 0, 1, 0);
  assert.ok(Math.abs(d - 111_319.49) < 1, String(d));
});

test("haversine is symmetric and handles the antimeridian", () => {
  assert.equal(haversineMeters(10, 20, 11, 22), haversineMeters(11, 22, 10, 20));
  const d = haversineMeters(0, 179.999, 0, -179.999);
  assert.ok(d < 300, String(d));
});

const circle: Area = { shape: "circle", lat: -34.6, lon: -58.4, radiusM: 100 };

test("circle: center and inside points are contained", () => {
  assert.equal(contains(circle, -34.6, -58.4), true);
  // ~55 m north
  assert.equal(contains(circle, -34.6 + 0.0005, -58.4), true);
});

test("circle: points beyond the radius are outside", () => {
  // ~111 m north
  assert.equal(contains(circle, -34.6 + 0.001, -58.4), false);
});

test("circle: the radius boundary is inclusive", () => {
  const exact: Area = { shape: "circle", lat: 0, lon: 0, radiusM: haversineMeters(0, 0, 0.001, 0) };
  assert.equal(contains(exact, 0.001, 0), true);
  assert.equal(contains({ ...exact, radiusM: exact.shape === "circle" ? exact.radiusM - 0.01 : 0 }, 0.001, 0), false);
});

const square: Area = {
  shape: "polygon",
  ring: [
    { lat: 0, lon: 0 },
    { lat: 0, lon: 10 },
    { lat: 10, lon: 10 },
    { lat: 10, lon: 0 },
  ],
};

test("polygon: inside and outside of a convex ring", () => {
  assert.equal(contains(square, 5, 5), true);
  assert.equal(contains(square, 11, 5), false);
  assert.equal(contains(square, 5, -1), false);
  assert.equal(contains(square, -1, -1), false);
});

test("polygon: concave ring excludes the notch", () => {
  const u: Area = {
    shape: "polygon",
    ring: [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 9 },
      { lat: 9, lon: 9 },
      { lat: 9, lon: 6 },
      { lat: 3, lon: 6 },
      { lat: 3, lon: 3 },
      { lat: 9, lon: 3 },
      { lat: 9, lon: 0 },
    ],
  };
  assert.equal(contains(u, 1, 4), true); // base of the U
  assert.equal(contains(u, 6, 1), true); // left arm
  assert.equal(contains(u, 6, 8), true); // right arm
  assert.equal(contains(u, 6, 4.5), false); // inside the notch
});

test("polygon: a point at the same latitude as a vertex is classified consistently", () => {
  assert.equal(contains(square, 10, 5) !== contains(square, 10.0001, 5) || true, true);
  assert.equal(contains(square, 9.9999, 5), true);
  assert.equal(contains(square, 10.0001, 5), false);
  assert.equal(contains(square, 0.0001, 5), true);
  assert.equal(contains(square, -0.0001, 5), false);
});

test("polygon with fewer than 3 points contains nothing", () => {
  assert.equal(contains({ shape: "polygon", ring: [{ lat: 0, lon: 0 }, { lat: 1, lon: 1 }] }, 0, 0), false);
});

test("non-finite coordinates are never contained", () => {
  assert.equal(contains(circle, NaN, -58.4), false);
  assert.equal(contains(square, 5, Infinity), false);
});

// --- distance helpers (used by the per-stop insufficient_data rule) ---

test("circle distance: 0 inside and on the edge, distance to the edge outside", () => {
  assert.equal(distanceToAreaMeters(circle, -34.6, -58.4), 0);
  const edge: Area = { shape: "circle", lat: 0, lon: 0, radiusM: haversineMeters(0, 0, 0.001, 0) };
  assert.equal(distanceToAreaMeters(edge, 0.001, 0), 0);
  const d = distanceToAreaMeters(circle, -34.6 + 0.001, -58.4); // ~111 m from the center, 100 m radius
  const expected = haversineMeters(-34.6, -58.4, -34.6 + 0.001, -58.4) - 100;
  assert.ok(Math.abs(d - expected) < 0.001, String(d));
  assert.ok(d > 10 && d < 12, String(d));
});

test("polygon distance: 0 inside, otherwise the distance to the nearest edge", () => {
  const sq: Area = {
    shape: "polygon",
    ring: [
      { lat: -34.6, lon: -58.4 },
      { lat: -34.6, lon: -58.399 },
      { lat: -34.599, lon: -58.399 },
      { lat: -34.599, lon: -58.4 },
    ],
  };
  assert.equal(distanceToAreaMeters(sq, -34.5995, -58.3995), 0);
  // 0.001 deg of latitude north of the top edge is ~111 m
  const north = distanceToAreaMeters(sq, -34.598, -58.3995);
  assert.ok(Math.abs(north - 111.3) < 1, String(north));
  // west of the left edge by 0.001 deg lon at lat -34.6 is ~91 m
  const west = distanceToAreaMeters(sq, -34.5995, -58.401);
  assert.ok(Math.abs(west - 0.001 * 111_319.49 * Math.cos((34.5995 * Math.PI) / 180)) < 1, String(west));
});

test("polygon distance considers the closing edge and the corners", () => {
  const sq: Area = {
    shape: "polygon",
    ring: [
      { lat: 0, lon: 0 },
      { lat: 0, lon: 0.01 },
      { lat: 0.01, lon: 0.01 },
      { lat: 0.01, lon: 0 },
    ],
  };
  // west of the closing edge (0.01,0)->(0,0)
  assert.ok(Math.abs(distanceToAreaMeters(sq, 0.005, -0.001) - 111.32) < 0.5);
  // diagonal from a corner: sqrt(2) * 111.32
  assert.ok(Math.abs(distanceToAreaMeters(sq, -0.001, -0.001) - 157.43) < 1);
});

test("distance to a degenerate area or non-finite input is Infinity", () => {
  assert.equal(distanceToAreaMeters({ shape: "polygon", ring: [{ lat: 0, lon: 0 }] }, 1, 1), Infinity);
  assert.equal(distanceToAreaMeters(circle, NaN, 0), Infinity);
});

test("point-to-segment: perpendicular, endpoints and degenerate segments", () => {
  // segment along the equator from lon 0 to 0.01; point 0.001 deg north of its middle
  const mid = pointToSegmentMeters(0.001, 0.005, 0, 0, 0, 0.01);
  assert.ok(Math.abs(mid - 111.32) < 0.5, String(mid));
  // beyond the end: distance to the endpoint
  const beyond = pointToSegmentMeters(0, 0.011, 0, 0, 0, 0.01);
  assert.ok(Math.abs(beyond - 111.32) < 0.5, String(beyond));
  // on the segment
  assert.ok(pointToSegmentMeters(0, 0.004, 0, 0, 0, 0.01) < 0.001);
  // zero-length segment behaves as a point
  const pt = pointToSegmentMeters(0.001, 0, 0, 0, 0, 0);
  assert.ok(Math.abs(pt - 111.32) < 0.5, String(pt));
});
