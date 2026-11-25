import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config";

test("defaults", () => {
  const c = loadConfig({});
  assert.equal(c.port, 3000);
  assert.equal(c.traccarUrl, "http://traccar-app:8082");
  assert.equal(c.dataDir, "/data");
  assert.equal(c.dbPath, "/data/docs.db");
  assert.equal(c.tz, "America/Argentina/Buenos_Aires");
  assert.equal(c.publicUrl, "https://gps.castecnologia.com.ar");
});

test("overrides, trailing slashes trimmed", () => {
  const c = loadConfig({ PORT: "8080", TRACCAR_URL: "http://t:1/", DOCS_PUBLIC_URL: "https://x.test/", DOCS_DATA_DIR: "/tmp/d" });
  assert.equal(c.port, 8080);
  assert.equal(c.traccarUrl, "http://t:1");
  assert.equal(c.publicUrl, "https://x.test");
  assert.equal(c.dbPath, "/tmp/d/docs.db");
});

test("strict numbers fall back, bad url or zone throws", () => {
  assert.equal(loadConfig({ PORT: "8080abc" }).port, 3000);
  assert.equal(loadConfig({ PORT: "1e3" }).port, 3000);
  assert.throws(() => loadConfig({ TRACCAR_URL: "nope" }), /TRACCAR_URL/);
  assert.throws(() => loadConfig({ TRACCAR_URL: "ftp://x" }), /http/);
  assert.throws(() => loadConfig({ DOCS_TZ: "Mars/Base" }), /DOCS_TZ/);
});

test("the generic TZ variable is ignored", () => {
  assert.equal(loadConfig({ TZ: "UTC" }).tz, "America/Argentina/Buenos_Aires");
});

test("stop minimum dwell defaults to 2 minutes, is overridable and strict", () => {
  assert.equal(loadConfig({}).stopMinDwellMs, 120_000);
  assert.equal(loadConfig({ DOCS_STOP_MIN_DWELL_MS: "300000" }).stopMinDwellMs, 300_000);
  assert.equal(loadConfig({ DOCS_STOP_MIN_DWELL_MS: "5m" }).stopMinDwellMs, 120_000);
});

const SMTP = { DOCS_SMTP_HOST: "smtp.test", DOCS_SMTP_USER: "u", DOCS_SMTP_PASSWORD: "p", DOCS_SMTP_FROM: "cas@test" };
const FULL = { DOCS_TRACCAR_TOKEN: "tok", ...SMTP };

test("alerts are disabled without a token, naming the missing variable and never a value", () => {
  assert.deepEqual(loadConfig({}).alerts, { disabled: "DOCS_TRACCAR_TOKEN is not set" });
  assert.deepEqual(loadConfig({ ...SMTP }).alerts, { disabled: "DOCS_TRACCAR_TOKEN is not set" });
  assert.deepEqual(loadConfig({ DOCS_TRACCAR_TOKEN: "  " }).alerts, { disabled: "DOCS_TRACCAR_TOKEN is not set" });
});

test("alerts are disabled when any SMTP setting is missing, each one named in the reason", () => {
  for (const key of ["DOCS_SMTP_HOST", "DOCS_SMTP_USER", "DOCS_SMTP_PASSWORD", "DOCS_SMTP_FROM"] as const) {
    const { [key]: _omitted, ...rest } = FULL;
    assert.deepEqual(loadConfig(rest).alerts, { disabled: `${key} is not set` });
  }
});

test("a complete token and SMTP set enables alerts with port 587 and a 60 s poll by default", () => {
  assert.deepEqual(loadConfig(FULL).alerts, {
    token: "tok",
    smtp: { host: "smtp.test", port: 587, user: "u", password: "p", from: "cas@test" },
    pollMs: 60_000,
  });
});

test("SMTP port is overridable and an invalid one disables alerts without echoing the value", () => {
  const ok = loadConfig({ ...FULL, DOCS_SMTP_PORT: "465" }).alerts;
  assert.ok("smtp" in ok && ok.smtp.port === 465);
  for (const bad of ["abc", "0", "70000", "58.7"]) {
    assert.deepEqual(loadConfig({ ...FULL, DOCS_SMTP_PORT: bad }).alerts, { disabled: "DOCS_SMTP_PORT is not a valid port" });
  }
});

test("poll interval is overridable, floored at 15 s, and a malformed value falls back to the default", () => {
  const poll = (raw: string) => {
    const a = loadConfig({ ...FULL, DOCS_ALERT_POLL_MS: raw }).alerts;
    assert.ok("pollMs" in a);
    return a.pollMs;
  };
  assert.equal(poll("120000"), 120_000);
  assert.equal(poll("15000"), 15_000);
  assert.equal(poll("1000"), 15_000);
  assert.equal(poll("1m"), 60_000);
});

test("a disabled reason never contains a configured secret value", () => {
  const secrets = { DOCS_TRACCAR_TOKEN: "TOKEN-s3cr3t-A1", DOCS_SMTP_HOST: "HOST-s3cr3t-B2", DOCS_SMTP_USER: "USER-s3cr3t-C3", DOCS_SMTP_PASSWORD: "PASS-s3cr3t-D4", DOCS_SMTP_FROM: "FROM-s3cr3t-E5" };
  const values = Object.values(secrets);
  const cases: Record<string, string | undefined>[] = [
    { ...secrets, DOCS_SMTP_PORT: "PORT-s3cr3t-F6" },
    { ...secrets, DOCS_SMTP_PORT: "0" },
    ...(Object.keys(secrets) as (keyof typeof secrets)[]).map((k) => ({ ...secrets, [k]: undefined })),
    ...(Object.keys(secrets) as (keyof typeof secrets)[]).map((k) => ({ ...secrets, [k]: "  " })),
  ];
  for (const env of cases) {
    const alerts = loadConfig(env).alerts;
    assert.ok("disabled" in alerts, JSON.stringify(Object.keys(env)));
    for (const v of values) assert.ok(!alerts.disabled.includes(v), `reason leaked ${v}`);
    assert.ok(!alerts.disabled.includes("PORT-s3cr3t-F6"));
  }
});
