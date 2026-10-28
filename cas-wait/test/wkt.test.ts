import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWkt } from "../src/wkt";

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
