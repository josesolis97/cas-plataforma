import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config";

test("defaults", () => {
  const c = loadConfig({});
  assert.equal(c.port, 3000);
  assert.equal(c.traccarUrl, "http://traccar-app:8082");
  assert.equal(c.dbPath, "/data/odometer.db");
  assert.equal(c.backfillDays, 90);
  assert.equal(c.tz, "America/Argentina/Buenos_Aires");
  assert.equal(c.token, "");
});

test("a missing token does not throw and is reported as empty", () => {
  assert.equal(loadConfig({ ODOMETER_TRACCAR_TOKEN: "  " }).token, "");
  assert.equal(loadConfig({ ODOMETER_TRACCAR_TOKEN: " abc " }).token, "abc");
});

test("env overrides, trailing slashes trimmed, bad numbers fall back", () => {
  const c = loadConfig({
    PORT: "8080",
    TRACCAR_URL: "http://t:8082//",
    ODOMETER_PUBLIC_URL: "https://x.test/",
    ODOMETER_BACKFILL_DAYS: "nope",
    TZ: "UTC",
  });
  assert.equal(c.port, 8080);
  assert.equal(c.traccarUrl, "http://t:8082");
  assert.equal(c.publicUrl, "https://x.test");
  assert.equal(c.backfillDays, 90);
  assert.equal(c.tz, "UTC");
});

test("PUBLIC_URL is accepted as a fallback", () => {
  assert.equal(loadConfig({ PUBLIC_URL: "https://y.test" }).publicUrl, "https://y.test");
});
