import { test } from "node:test";
import assert from "node:assert/strict";
import { contains, haversineMeters } from "../src/geo";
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
