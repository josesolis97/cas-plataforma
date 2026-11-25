import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyArea, parseWkt } from "../src/wkt";
import { contains } from "../src/geo";

test("CIRCLE reads lat lon order and a radius in meters", () => {
  const r = parseWkt("CIRCLE (-34.6037 -58.3816, 250)");
  assert.deepEqual(r, { ok: true, area: { shape: "circle", lat: -34.6037, lon: -58.3816, radiusM: 250 } });
});

test("CIRCLE tolerates case, extra whitespace and decimal radius", () => {
  const r = parseWkt("  circle(  -34.5   -58.4 ,  12.5 )  ");
  assert.deepEqual(r, { ok: true, area: { shape: "circle", lat: -34.5, lon: -58.4, radiusM: 12.5 } });
});

test("CIRCLE with a non-positive or non-numeric radius is rejected", () => {
  for (const w of ["CIRCLE (-34 -58, 0)", "CIRCLE (-34 -58, -5)", "CIRCLE (-34 -58, abc)", "CIRCLE (-34 -58)", "CIRCLE ()"]) {
    assert.deepEqual(parseWkt(w), { ok: false, reason: "unsupported_shape" }, w);
  }
});

test("single-ring POLYGON reads lat lon pairs and drops a repeated closing point", () => {
  const r = parseWkt("POLYGON ((-34 -58, -34 -57, -33 -57, -33 -58, -34 -58))");
  assert.deepEqual(r, {
    ok: true,
    area: {
      shape: "polygon",
      ring: [
        { lat: -34, lon: -58 },
        { lat: -34, lon: -57 },
        { lat: -33, lon: -57 },
        { lat: -33, lon: -58 },
      ],
    },
  });
});

test("POLYGON stored open (no repeated closing point) is accepted as is", () => {
  const r = parseWkt("POLYGON ((-34 -58, -34 -57, -33 -57))");
  assert.equal(r.ok, true);
  if (r.ok && r.area.shape === "polygon") assert.equal(r.area.ring.length, 3);
});

test("POLYGON with fewer than 3 distinct points is rejected", () => {
  assert.deepEqual(parseWkt("POLYGON ((-34 -58, -34 -57))"), { ok: false, reason: "unsupported_shape" });
  assert.deepEqual(parseWkt("POLYGON ((-34 -58, -34 -57, -34 -58))"), { ok: false, reason: "unsupported_shape" });
});

test("multi-ring POLYGON (holes) is unsupported", () => {
  const w = "POLYGON ((-34 -58, -34 -57, -33 -57, -33 -58, -34 -58), (-33.8 -57.8, -33.8 -57.5, -33.5 -57.5))";
  assert.deepEqual(parseWkt(w), { ok: false, reason: "unsupported_shape" });
});

test("LINESTRING, unknown and malformed WKT are unsupported", () => {
  for (const w of ["LINESTRING (-34 -58, -33 -57)", "POINT (-34 -58)", "MULTIPOLYGON (((0 0, 0 1, 1 1)))", "", "garbage", "POLYGON ((a b, c d, e f))", "POLYGON"]) {
    assert.deepEqual(parseWkt(w), { ok: false, reason: "unsupported_shape" }, w);
  }
});

test("coordinates out of range are rejected", () => {
  assert.deepEqual(parseWkt("CIRCLE (95 -58, 10)"), { ok: false, reason: "unsupported_shape" });
  assert.deepEqual(parseWkt("CIRCLE (-34 -200, 10)"), { ok: false, reason: "unsupported_shape" });
  assert.deepEqual(parseWkt("POLYGON ((-34 -58, -34 190, -33 -57))"), { ok: false, reason: "unsupported_shape" });
});

test("real Traccar formats parse with lat lon order (a swapped fixture is not inside)", () => {
  const c = parseWkt("CIRCLE (-34.6 -58.4, 150)");
  assert.deepEqual(c, { ok: true, area: { shape: "circle", lat: -34.6, lon: -58.4, radiusM: 150 } });
  const p = parseWkt("POLYGON ((-34.6 -58.4, -34.6 -58.3, -34.5 -58.3, -34.5 -58.4, -34.6 -58.4))");
  assert.equal(p.ok, true);
  if (c.ok && p.ok) {
    assert.equal(contains(c.area, -34.6, -58.4), true);
    assert.equal(contains(c.area, -58.4, -34.6), false); // lon lat swapped
    assert.equal(contains(p.area, -34.55, -58.35), true);
    assert.equal(contains(p.area, -58.35, -34.55), false);
  }
});

test("LINESTRING and multi-ring polygons are unsupported_shape", () => {
  assert.deepEqual(parseWkt("LINESTRING (-34.6 -58.4, -34.5 -58.3)"), { ok: false, reason: "unsupported_shape" });
  assert.deepEqual(
    parseWkt("POLYGON ((0 0, 0 10, 10 10, 0 0), (1 1, 1 2, 2 2, 1 1))"),
    { ok: false, reason: "unsupported_shape" },
  );
});

test("extra whitespace, newlines and many decimals are tolerated", () => {
  const r = parseWkt("\n  POLYGON  (  (  -34.123456789012   -58.987654321098 ,\t-34.1 -58.9,   -34.0 -58.95 )  )  \n");
  assert.equal(r.ok, true);
  if (r.ok && r.area.shape === "polygon") assert.equal(r.area.ring[0]!.lat, -34.123456789012);
  const c = parseWkt("CIRCLE (-34.60371234567 -58.38161234567, 149.99999)");
  assert.deepEqual(c, { ok: true, area: { shape: "circle", lat: -34.60371234567, lon: -58.38161234567, radiusM: 149.99999 } });
});

test("malformed strings are unsupported_shape", () => {
  for (const w of ["CIRCLE (-34.6 -58.4, 150", "CIRCLE -34.6 -58.4, 150", "CIRCLE (-34.6, 150)", "CIRCLE (a b, 5)", "POLYGON ((1 2 3, 4 5 6, 7 8 9))", "POLYGON (( , , ))", "POLYGON ((-34 -58, -34 -57, -33 -57)", "(-34 -58)", "CIRCLE (-34 -58, )", "CIRCLE (-34 -58, Infinity)"]) {
    assert.deepEqual(parseWkt(w), { ok: false, reason: "unsupported_shape" }, w);
  }
});

test("classifyArea names the supported shape and returns null for anything else", () => {
  assert.equal(classifyArea("CIRCLE (-34.6 -58.4, 150)"), "circle");
  assert.equal(classifyArea("POLYGON ((0 0, 0 1, 1 1, 0 0))"), "polygon");
  assert.equal(classifyArea("LINESTRING (0 0, 1 1)"), null);
  assert.equal(classifyArea(""), null);
  assert.equal(classifyArea("garbage"), null);
});
