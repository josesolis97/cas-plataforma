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
    ODOMETER_TZ: "UTC",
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

test("the generic TZ variable is ignored; ODOMETER_TZ is the only zone source", () => {
  assert.equal(loadConfig({ TZ: "UTC" }).tz, "America/Argentina/Buenos_Aires");
  assert.equal(loadConfig({ TZ: "UTC", ODOMETER_TZ: "America/New_York" }).tz, "America/New_York");
});

test("an invalid ODOMETER_TZ throws", () => {
  assert.throws(() => loadConfig({ ODOMETER_TZ: "Mars/Olympus" }), /ODOMETER_TZ/);
});

test("TRACCAR_URL must be a valid http(s) URL", () => {
  assert.throws(() => loadConfig({ TRACCAR_URL: "not a url" }), /TRACCAR_URL/);
  assert.throws(() => loadConfig({ TRACCAR_URL: "ftp://t:21" }), /TRACCAR_URL/);
  assert.throws(() => loadConfig({ TRACCAR_URL: "traccar-app:8082" }), /TRACCAR_URL/);
  assert.equal(loadConfig({ TRACCAR_URL: "https://t.test/" }).traccarUrl, "https://t.test");
});

test("Traccar request timeout: default 15000, configurable, invalid values fall back", () => {
  assert.equal(loadConfig({}).traccarTimeoutMs, 15_000);
  assert.equal(loadConfig({ ODOMETER_TRACCAR_TIMEOUT_MS: "30000" }).traccarTimeoutMs, 30_000);
  for (const bad of ["0", "-5", "abc", "1.5"]) assert.equal(loadConfig({ ODOMETER_TRACCAR_TIMEOUT_MS: bad }).traccarTimeoutMs, 15_000, bad);
});
