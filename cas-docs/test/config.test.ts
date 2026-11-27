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
const SMTP_OBJ = { host: "smtp.test", port: 587, user: "u", password: "p", from: "cas@test" };

test("alerts are inert without a token, naming the missing variable and never a value", () => {
  assert.deepEqual(loadConfig({}).alerts, { disabled: "DOCS_TRACCAR_TOKEN is not set" });
  assert.deepEqual(loadConfig({ ...SMTP }).alerts, { disabled: "DOCS_TRACCAR_TOKEN is not set" });
  assert.deepEqual(loadConfig({ DOCS_TRACCAR_TOKEN: "  " }).alerts, { disabled: "DOCS_TRACCAR_TOKEN is not set" });
  assert.deepEqual(loadConfig({ ...SMTP, DOCS_STOP_ALERT_EMAILS: "off" }).alerts, { disabled: "DOCS_TRACCAR_TOKEN is not set" });
});

test("a token alone enables track-only mode: no SMTP, the missing variable named in the reason (R11, S10)", () => {
  assert.deepEqual(loadConfig({ DOCS_TRACCAR_TOKEN: "tok" }).alerts, {
    token: "tok",
    pollMs: 60_000,
    smtp: null,
    smtpDisabledReason: "DOCS_SMTP_HOST is not set",
    stopEmails: true,
  });
});

test("any missing SMTP setting leaves the token enabled without SMTP, each one named in the reason", () => {
  for (const key of ["DOCS_SMTP_HOST", "DOCS_SMTP_USER", "DOCS_SMTP_PASSWORD", "DOCS_SMTP_FROM"] as const) {
    const { [key]: _omitted, ...rest } = FULL;
    const a = loadConfig(rest).alerts;
    assert.ok("token" in a);
    assert.equal(a.token, "tok");
    assert.equal(a.smtp, null);
    assert.equal(a.smtpDisabledReason, `${key} is not set`);
  }
});

test("a complete token and SMTP set enables everything with port 587, a 60 s poll and stop emails on by default", () => {
  assert.deepEqual(loadConfig(FULL).alerts, {
    token: "tok",
    smtp: SMTP_OBJ,
    smtpDisabledReason: null,
    pollMs: 60_000,
    stopEmails: true,
  });
});

test("SMTP port is overridable and an invalid one drops SMTP, not the token, without echoing the value", () => {
  const ok = loadConfig({ ...FULL, DOCS_SMTP_PORT: "465" }).alerts;
  assert.ok("smtp" in ok && ok.smtp !== null && ok.smtp.port === 465);
  for (const bad of ["abc", "0", "70000", "58.7"]) {
    const a = loadConfig({ ...FULL, DOCS_SMTP_PORT: bad }).alerts;
    assert.ok("token" in a);
    assert.equal(a.smtp, null);
    assert.equal(a.smtpDisabledReason, "DOCS_SMTP_PORT is not a valid port");
  }
});

test("poll interval is overridable, floored at 15 s, and a malformed value falls back to the default, with or without SMTP", () => {
  const poll = (env: Record<string, string>, raw: string) => {
    const a = loadConfig({ ...env, DOCS_ALERT_POLL_MS: raw }).alerts;
    assert.ok("pollMs" in a);
    return a.pollMs;
  };
  for (const env of [FULL, { DOCS_TRACCAR_TOKEN: "tok" }]) {
    assert.equal(poll(env, "120000"), 120_000);
    assert.equal(poll(env, "15000"), 15_000);
    assert.equal(poll(env, "1000"), 15_000);
    assert.equal(poll(env, "1m"), 60_000);
  }
  assert.equal(poll({ ...SMTP, DOCS_TRACCAR_TOKEN: "tok", DOCS_SMTP_PORT: "0" }, "120000"), 120_000, "an invalid SMTP port does not skip the poll interval");
});

test("DOCS_STOP_ALERT_EMAILS=off is the kill switch for stop emails; any other value keeps them on (R12)", () => {
  const stopEmails = (raw: string | undefined, env: Record<string, string> = FULL) => {
    const a = loadConfig({ ...env, ...(raw === undefined ? {} : { DOCS_STOP_ALERT_EMAILS: raw }) }).alerts;
    assert.ok("stopEmails" in a);
    return a.stopEmails;
  };
  assert.equal(stopEmails(undefined), true);
  assert.equal(stopEmails("off"), false);
  assert.equal(stopEmails(" OFF "), false);
  assert.equal(stopEmails("on"), true);
  assert.equal(stopEmails(""), true);
  assert.equal(stopEmails("0"), true, "only the documented word switches it off");
  assert.equal(stopEmails("off", { DOCS_TRACCAR_TOKEN: "tok" }), false);
});

test("an SMTP reason never contains a configured secret value", () => {
  const secrets = { DOCS_TRACCAR_TOKEN: "TOKEN-s3cr3t-A1", DOCS_SMTP_HOST: "HOST-s3cr3t-B2", DOCS_SMTP_USER: "USER-s3cr3t-C3", DOCS_SMTP_PASSWORD: "PASS-s3cr3t-D4", DOCS_SMTP_FROM: "FROM-s3cr3t-E5" };
  const values = Object.values(secrets);
  const cases: Record<string, string | undefined>[] = [
    { ...secrets, DOCS_SMTP_PORT: "PORT-s3cr3t-F6" },
    { ...secrets, DOCS_SMTP_PORT: "0" },
    ...(Object.keys(secrets) as (keyof typeof secrets)[]).filter((k) => k !== "DOCS_TRACCAR_TOKEN").flatMap((k) => [{ ...secrets, [k]: undefined }, { ...secrets, [k]: "  " }]),
  ];
  for (const env of cases) {
    const alerts = loadConfig(env).alerts;
    assert.ok("token" in alerts, JSON.stringify(Object.keys(env)));
    assert.equal(alerts.smtp, null);
    const reason = alerts.smtpDisabledReason ?? "";
    assert.notEqual(reason, "");
    for (const v of values) assert.ok(!reason.includes(v), `reason leaked ${v}`);
    assert.ok(!reason.includes("PORT-s3cr3t-F6"));
  }
  for (const k of ["DOCS_TRACCAR_TOKEN"] as const) {
    const a = loadConfig({ ...secrets, [k]: undefined }).alerts;
    assert.ok("disabled" in a);
    for (const v of values) assert.ok(!a.disabled.includes(v));
  }
});
