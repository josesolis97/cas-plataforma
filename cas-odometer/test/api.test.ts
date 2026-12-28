import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/server";
import { OdometerStore } from "../src/store";
import { disabledScheduler } from "../src/scheduler";
import { createUserTraccar } from "../src/session";
import { TraccarError, type LatestPosition } from "../src/traccar";

const ORIGIN = "https://gps.test";
const TZ = "America/Argentina/Buenos_Aires";

interface FakeUser {
  id: number;
  name: string;
  devices: number[];
  readonly?: boolean;
  deviceReadonly?: boolean;
}
const USERS: Record<string, FakeUser> = {
  ana: { id: 1, name: "Ana", devices: [1, 2] },
  ro: { id: 2, name: "Ro", devices: [1, 2], readonly: true },
  dro: { id: 3, name: "Dro", devices: [1, 2], deviceReadonly: true },
  one: { id: 4, name: "One", devices: [1] },
  big: { id: 5, name: "Big", devices: Array.from({ length: 501 }, (_, i) => i + 1) },
};

/** Fake Traccar for the USER's cookie: only /api/session and /api/devices exist. */
function fakeTraccar() {
  const calls: { path: string; method: string | undefined }[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    calls.push({ path: u.pathname + u.search, method: init?.method });
    const cookie = (init?.headers as Record<string, string>).cookie ?? "";
    const user = USERS[cookie.replace(/^sid=/, "")];
    if (!user) return new Response("{}", { status: 401 });
    if (u.pathname === "/api/session") return Response.json({ id: user.id, name: user.name, readonly: user.readonly, deviceReadonly: user.deviceReadonly });
    if (u.pathname === "/api/devices") {
      const id = u.searchParams.get("id");
      const list = user.devices.filter((d) => id === null || String(d) === id).map((d) => ({ id: d, name: `Unit ${d}` }));
      return Response.json(list);
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { calls, user: createUserTraccar({ fetch: f, traccarUrl: "http://traccar.test" }) };
}

import type { RoutePoint } from "../src/idle";

interface Harness {
  base: string;
  store: OdometerStore;
  position: {
    current: LatestPosition | null;
    fail: boolean | "denied";
    gate: Promise<void> | null;
    arrivals: number;
    /** Resolves once `n` position reads have started (and are waiting on the gate, if any). */
    arrived: (n: number) => Promise<void>;
  };
  today: { km: number | null; fail: boolean | "denied" };
  route: { points: RoutePoint[]; fail: boolean; calls: { from: Date; to: Date }[] };
  reader: { latest: number; summary: number; summaryArgs: { from: Date; to: Date }[] };
  clock: { t: number; step: number };
  server: ReturnType<typeof createApp>;
  calls: { path: string; method: string | undefined }[];
}

async function withApi(
  fn: (h: Harness) => Promise<void>,
  opts: { token?: boolean; seed?: boolean; tz?: string } = {},
) {
  const store = new OdometerStore(":memory:");
  const traccar = fakeTraccar();
  const waiters: { n: number; resolve: () => void }[] = [];
  const position: Harness["position"] = {
    current: { km: 100, source: "device", positionId: 5, positionAt: "2026-03-10T14:30:00.000Z" },
    fail: false,
    gate: null,
    arrivals: 0,
    arrived: (n) =>
      position.arrivals >= n ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ n, resolve })),
  };
  const today = { km: 0 as number | null, fail: false as boolean | "denied" };
  const route: Harness["route"] = { points: [], fail: false, calls: [] };
  const counters = { latest: 0, summary: 0, summaryArgs: [] as { from: Date; to: Date }[] };
  const clock = { t: Date.parse("2026-03-10T15:00:00.000Z"), step: 1000 };
  const reader =
    opts.token === false
      ? null
      : {
          async latestPosition() {
            counters.latest++;
            position.arrivals++;
            for (const w of waiters) if (position.arrivals >= w.n) w.resolve();
            if (position.gate) await position.gate;
            if (position.fail === "denied") throw new TraccarError("access_denied", "denied", "/api/positions", 400);
            if (position.fail) throw new TraccarError("transient", "down", "/api/positions");
            return position.current;
          },
          async summaryFor(ids: number[], from: Date, to: Date) {
            counters.summary++;
            counters.summaryArgs.push({ from, to });
            if (today.fail === "denied") throw new TraccarError("access_denied", "denied", "/api/reports/summary", 400);
            if (today.fail) throw new TraccarError("transient", "down", "/api/reports/summary");
            return new Map(ids.map((id) => [id, { km: today.km ?? 0, source: "summary" as const }]));
          },
          async route(_id: number, from: Date, to: Date) {
            route.calls.push({ from, to });
            if (route.fail) throw new TraccarError("transient", "down", "/api/reports/route");
            return route.points;
          },
        };
  if (opts.seed !== false) {
    store.seedMeter(1, { km: 100, source: "device", positionId: 5, positionAt: "2026-03-10T14:30:00.000Z" }, "2026-03-10T14:00:00.000Z");
  }
  const app = createApp({
    store,
    scheduler: disabledScheduler("no_token", () => {}),
    user: traccar.user,
    reader,
    publicUrl: ORIGIN,
    tz: opts.tz ?? TZ,
    now: () => new Date((clock.t += clock.step)),
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  try {
    await fn({
      base: `http://127.0.0.1:${(app.address() as AddressInfo).port}/odometer-api`,
      store,
      position,
      today,
      route,
      reader: counters,
      clock,
      server: app,
      calls: traccar.calls,
    });
  } finally {
    await new Promise((r) => app.close(r));
    store.close();
  }
}

type Init = { cookie?: string; method?: string; body?: unknown; headers?: Record<string, string> };
async function call(h: Harness, path: string, init: Init = {}) {
  const method = init.method ?? "GET";
  const headers: Record<string, string> = { ...init.headers };
  if (init.cookie) headers.cookie = `sid=${init.cookie}`;
  if (method !== "GET" && !("content-type" in headers)) headers["content-type"] = "application/json";
  if (method !== "GET" && !("origin" in headers)) headers.origin = ORIGIN;
  const res = await fetch(`${h.base}${path}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as any) : null };
}

const reset = (h: Harness, cookie = "ana", expectedBaselineAt?: string, device = 1) =>
  call(h, `/meter/${device}/reset`, { cookie, method: "POST", body: { expectedBaselineAt: expectedBaselineAt ?? "2026-03-10T14:00:00.000Z", note: "ida" } });

test("every user route answers 401 without a valid Traccar session", async () => {
  await withApi(async (h) => {
    for (const path of ["/meter/1", "/daily?deviceIds=1&from=2026-03-01&to=2026-03-02", "/trips?deviceIds=1&from=2026-03-01&to=2026-03-02"]) {
      assert.equal((await call(h, path)).status, 401, path);
      assert.equal((await call(h, path, { cookie: "nobody" })).status, 401, path);
    }
    assert.equal((await call(h, "/meter/1/reset", { method: "POST", body: {} })).status, 401);
  });
});

test("a device the user cannot see is 403, for reads and writes", async () => {
  await withApi(async (h) => {
    assert.equal((await call(h, "/meter/9", { cookie: "ana" })).status, 403);
    assert.equal((await reset(h, "ana", undefined, 9)).status, 403);
    assert.equal((await call(h, "/daily?deviceIds=9&from=2026-03-01&to=2026-03-02", { cookie: "ana" })).status, 403);
    assert.equal((await call(h, "/daily?deviceIds=1,9&from=2026-03-01&to=2026-03-02", { cookie: "ana" })).status, 403);
  });
});

test("GET meter returns the baseline plus the live partial and today km", async () => {
  await withApi(async (h) => {
    h.position.current = { km: 112.3456, source: "device", positionId: 6, positionAt: "2026-03-10T14:55:00.000Z" };
    h.today.km = 7.12345;
    const ana = await call(h, "/meter/1", { cookie: "ana" });
    assert.equal(ana.status, 200);
    assert.deepEqual(ana.body, {
      deviceId: 1,
      baselineKm: 100,
      baselineSource: "device",
      baselineAt: "2026-03-10T14:00:00.000Z",
      canReset: true,
      currentKm: 112.346,
      currentSource: "device",
      positionAt: "2026-03-10T14:55:00.000Z",
      partialKm: 12.346,
      sourceMismatch: false,
      clamped: false,
      todayKm: 7.123,
      liveError: null,
    });
    assert.equal((await call(h, "/meter/1", { cookie: "ro" })).body.canReset, false);
    assert.equal((await call(h, "/meter/1", { cookie: "dro" })).body.canReset, false);
  });
});

test("GET meter: today is counted from the local midnight of ODOMETER_TZ until now", async () => {
  await withApi(async (h) => {
    await call(h, "/meter/1", { cookie: "ana" });
    const { from, to } = h.reader.summaryArgs[0]!;
    assert.equal(from.toISOString(), "2026-03-10T03:00:00.000Z");
    assert.ok(to.getTime() > Date.parse("2026-03-10T15:00:00.000Z"));
  });
});

test("GET meter: a source change has no partial, an odometer going backwards is clamped to 0", async () => {
  await withApi(async (h) => {
    h.position.current = { km: 120, source: "gps", positionId: 6, positionAt: null };
    const m = (await call(h, "/meter/1", { cookie: "ana" })).body;
    assert.equal(m.partialKm, null);
    assert.equal(m.sourceMismatch, true);
    assert.equal(m.clamped, false);
    assert.equal(m.currentSource, "gps");
    h.clock.t += 60_000;
    h.position.current = { km: 90, source: "device", positionId: 7, positionAt: null };
    const c = (await call(h, "/meter/1", { cookie: "ana" })).body;
    assert.equal(c.partialKm, 0);
    assert.equal(c.clamped, true);
    assert.equal(c.sourceMismatch, false);
  });
});

test("GET meter: a device-source baseline on an ignoreOdometer device (now gps) is flagged, not reset", async () => {
  await withApi(async (h) => {
    h.position.current = { km: 0, source: "gps", positionId: 8, positionAt: null };
    const m = (await call(h, "/meter/1", { cookie: "ana" })).body;
    assert.equal(m.baselineSource, "device");
    assert.equal(m.currentSource, "gps");
    assert.equal(m.sourceMismatch, true);
    assert.equal(m.partialKm, null);
    assert.equal(h.store.meter(1)!.baselineSource, "device");
    assert.equal(h.store.meter(1)!.baselineAt, "2026-03-10T14:00:00.000Z");
    const list = await call(h, "/trips?deviceIds=1&from=2026-03-01&to=2026-03-31", { cookie: "ana" });
    assert.equal(list.body.trips.length, 0);
  });
});

test("GET meter: current position and today are cached per device for 30 s", async () => {
  await withApi(async (h) => {
    h.clock.step = 0;
    await call(h, "/meter/1", { cookie: "ana" });
    await call(h, "/meter/1", { cookie: "ro" });
    assert.deepEqual([h.reader.latest, h.reader.summary], [1, 1]);
    h.clock.t += 29_000;
    await call(h, "/meter/1", { cookie: "ana" });
    assert.equal(h.reader.latest, 1);
    h.clock.t += 2_000;
    await call(h, "/meter/1", { cookie: "ana" });
    assert.deepEqual([h.reader.latest, h.reader.summary], [2, 2]);
  });
});

test("GET meter: live failures keep serving the stored meter with a liveError", async () => {
  await withApi(async (h) => {
    h.position.fail = true;
    const m = await call(h, "/meter/1", { cookie: "ana" });
    assert.equal(m.status, 200);
    assert.equal(m.body.baselineKm, 100);
    assert.equal(m.body.currentKm, null);
    assert.equal(m.body.partialKm, null);
    assert.equal(m.body.todayKm, null);
    assert.equal(m.body.liveError, "traccar_unavailable");
    // Failures are not cached: the next read retries.
    h.position.fail = false;
    assert.equal((await call(h, "/meter/1", { cookie: "ana" })).body.liveError, null);
  });
});

test("GET meter: a token without access to the device reports liveError technical_token_no_access", async () => {
  await withApi(async (h) => {
    h.position.fail = "denied";
    const m = await call(h, "/meter/1", { cookie: "ana" });
    assert.equal(m.status, 200);
    assert.equal(m.body.currentKm, null);
    assert.equal(m.body.liveError, "technical_token_no_access");
  });
});

test("GET meter: only today failing keeps the position fields", async () => {
  await withApi(async (h) => {
    h.today.fail = true;
    const m = (await call(h, "/meter/1", { cookie: "ana" })).body;
    assert.equal(m.currentKm, 100);
    assert.equal(m.partialKm, 0);
    assert.equal(m.todayKm, null);
    assert.equal(m.liveError, "traccar_unavailable");
  });
});

test("GET meter: a device without a position reports liveError no_position", async () => {
  await withApi(async (h) => {
    h.position.current = null;
    const m = (await call(h, "/meter/1", { cookie: "ana" })).body;
    assert.equal(m.liveError, "no_position");
    assert.equal(m.currentKm, null);
  });
});

test("two parallel first reads seed exactly one baseline", async () => {
  await withApi(async (h) => {
    const [a, b] = await Promise.all([call(h, "/meter/2", { cookie: "ana" }), call(h, "/meter/2", { cookie: "ana" })]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(a.body.baselineAt, b.body.baselineAt);
    assert.equal(h.store.meter(2)!.baselineAt, a.body.baselineAt);
    assert.equal(h.store.trips([2], "2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z").length, 0);
  });
});

test("GET meter seeds the baseline lazily from the technical reader, with no trip", async () => {
  await withApi(async (h) => {
    const r = await call(h, "/meter/2", { cookie: "ana" });
    assert.equal(r.status, 200);
    assert.equal(r.body.baselineKm, 100);
    assert.equal(h.store.trips([2], "2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z").length, 0);
  });
});

test("GET meter fills a baseline once the device finally has a position", async () => {
  await withApi(async (h) => {
    h.position.current = null;
    assert.equal((await call(h, "/meter/2", { cookie: "ana" })).body.baselineKm, null);
    h.clock.t += 60_000;
    h.position.current = { km: 7, source: "gps", positionId: 1, positionAt: null };
    const r = await call(h, "/meter/2", { cookie: "ana" });
    assert.equal(r.body.baselineKm, 7);
    assert.equal(r.body.baselineSource, "gps");
    // The segment starts when the baseline is filled.
    assert.equal(r.body.baselineAt, h.store.meter(2)!.baselineAt);
  });
});

test("without the technical token a missing meter is a clear 503, an existing one is still served", async () => {
  await withApi(async (h) => {
    const missing = await call(h, "/meter/2", { cookie: "ana" });
    assert.equal(missing.status, 503);
    assert.equal(missing.body.error, "technical_token_missing");
    const served = await call(h, "/meter/1", { cookie: "ana" });
    assert.equal(served.status, 200);
    assert.equal(served.body.liveError, "technical_token_missing");
    assert.equal(served.body.currentKm, null);
    const r = await reset(h);
    assert.equal(r.status, 503);
    assert.equal(r.body.error, "technical_token_missing");
    assert.equal(h.store.meter(1)!.baselineAt, "2026-03-10T14:00:00.000Z");
  }, { token: false });
});

test("reset closes the open segment as a trip and opens a new baseline", async () => {
  await withApi(async (h) => {
    h.position.current = { km: 130.5, source: "device", positionId: 9, positionAt: "2026-03-10T14:59:00.000Z" };
    const r = await reset(h);
    assert.equal(r.status, 201);
    assert.equal(r.body.trip.km, 30.5);
    assert.equal(r.body.trip.clamped, false);
    assert.equal(r.body.trip.sourceMismatch, false);
    assert.equal(r.body.trip.userName, "Ana");
    assert.equal(r.body.trip.note, "ida");
    assert.equal(r.body.trip.canEdit, true);
    assert.equal(r.body.trip.startedAt, "2026-03-10T14:00:00.000Z");
    assert.equal(r.body.meter.baselineKm, 130.5);
    assert.equal(r.body.meter.partialKm, 0);
    assert.notEqual(r.body.meter.baselineAt, "2026-03-10T14:00:00.000Z");
    assert.equal(r.body.meter.canReset, true);
    // The fix time of the position used for the new baseline is persisted.
    assert.equal(h.store.meter(1)!.baselinePositionAt, "2026-03-10T14:59:00.000Z");
    assert.equal(h.store.trip(r.body.trip.id)!.endedPositionAt, "2026-03-10T14:59:00.000Z");
  });
});

test("reset rounds the trip km to 3 decimals", async () => {
  await withApi(async (h) => {
    h.position.current = { km: 130.123456, source: "device", positionId: 9, positionAt: null };
    assert.equal((await reset(h)).body.trip.km, 30.123);
  });
});

test("reset when the odometer went backwards stores km 0 with clamped", async () => {
  await withApi(async (h) => {
    h.position.current = { km: 80, source: "device", positionId: 9, positionAt: null };
    const r = await reset(h);
    assert.equal(r.status, 201);
    assert.equal(r.body.trip.km, 0);
    assert.equal(r.body.trip.clamped, true);
    assert.equal(r.body.trip.sourceMismatch, false);
  });
});

test("reset when the source changed stores no km and flags sourceMismatch", async () => {
  await withApi(async (h) => {
    h.position.current = { km: 5000, source: "gps", positionId: 9, positionAt: null };
    const r = await reset(h);
    assert.equal(r.status, 201);
    assert.equal(r.body.trip.km, null);
    assert.equal(r.body.trip.sourceMismatch, true);
    assert.equal(r.body.trip.clamped, false);
    assert.equal(r.body.meter.baselineSource, "gps");
    const list = await call(h, "/trips?deviceIds=1&from=2026-03-01&to=2026-03-31", { cookie: "ana" });
    assert.equal(list.body.trips[0].km, null);
    assert.equal(list.body.trips[0].sourceMismatch, true);
  });
});

test("a reset with a stale expectedBaselineAt is 409 stale_meter and changes nothing", async () => {
  await withApi(async (h) => {
    const r = await reset(h, "ana", "2026-03-01T00:00:00.000Z");
    assert.equal(r.status, 409);
    assert.equal(r.body.error, "stale_meter");
    assert.equal(h.store.trips([1], "2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z").length, 0);
  });
});

test("two concurrent resets with the same expectedBaselineAt: exactly one 201 and one 409", async () => {
  await withApi(async (h) => {
    let release!: () => void;
    h.position.gate = new Promise<void>((r) => (release = r));
    h.position.current = { km: 120, source: "device", positionId: 9, positionAt: null };
    const a = reset(h);
    const b = reset(h, "ana");
    // Both requests are inside the Traccar read before either may write.
    await h.position.arrived(2);
    release();
    const statuses = (await Promise.all([a, b])).map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409]);
    assert.equal(h.store.trips([1], "2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z").length, 1);
  });
});

test("reset fails with 503 and keeps the baseline when Traccar cannot give the latest position", async () => {
  await withApi(async (h) => {
    h.position.fail = true;
    const r = await reset(h);
    assert.equal(r.status, 503);
    assert.equal(r.body.error, "traccar_unavailable");
    assert.equal(h.store.meter(1)!.baselineAt, "2026-03-10T14:00:00.000Z");
  });
});

test("reset fails with 503 technical_token_no_access when the token cannot see the device", async () => {
  await withApi(async (h) => {
    h.position.fail = "denied";
    const r = await reset(h);
    assert.equal(r.status, 503);
    assert.equal(r.body.error, "technical_token_no_access");
    assert.equal(h.store.meter(1)!.baselineAt, "2026-03-10T14:00:00.000Z");
  });
});

test("reset without a latest position is 422 no_position", async () => {
  await withApi(async (h) => {
    h.position.current = null;
    const r = await reset(h);
    assert.equal(r.status, 422);
    assert.equal(r.body.error, "no_position");
  });
});

test("reset validates its body", async () => {
  await withApi(async (h) => {
    const bad = async (body: unknown) => (await call(h, "/meter/1/reset", { cookie: "ana", method: "POST", body })).status;
    assert.equal(await bad({}), 400);
    assert.equal(await bad({ expectedBaselineAt: 5 }), 400);
    assert.equal(await bad({ expectedBaselineAt: "x", note: "n".repeat(501) }), 400);
    assert.equal((await call(h, "/meter/1/reset", { cookie: "ana", method: "POST", body: undefined })).status, 400);
  });
});

test("readonly and deviceReadonly users get 403 on every write and nothing changes", async () => {
  await withApi(async (h) => {
    const ok = await reset(h);
    const id = ok.body.trip.id as number;
    const baselineAt = ok.body.meter.baselineAt as string;
    for (const cookie of ["ro", "dro"]) {
      assert.equal((await reset(h, cookie, baselineAt)).status, 403, cookie);
      assert.equal((await call(h, `/trips/${id}`, { cookie, method: "PATCH", body: { note: "x" } })).status, 403, cookie);
      assert.equal((await call(h, `/trips/${id}`, { cookie, method: "DELETE" })).status, 403, cookie);
    }
    assert.equal(h.store.meter(1)!.baselineAt, baselineAt);
    assert.equal(h.store.trip(id)!.note, "ida");
  });
});

test("CSRF: a foreign Origin or Referer is rejected, and POST/PATCH must be JSON", async () => {
  await withApi(async (h) => {
    const id = (await reset(h)).body.trip.id as number;
    const evil = { origin: "https://evil.test" };
    assert.equal((await call(h, "/meter/1/reset", { cookie: "ana", method: "POST", body: {}, headers: evil })).status, 403);
    assert.equal((await call(h, `/trips/${id}`, { cookie: "ana", method: "PATCH", body: { note: "x" }, headers: evil })).status, 403);
    assert.equal((await call(h, `/trips/${id}`, { cookie: "ana", method: "DELETE", headers: evil })).status, 403);
    // No Origin: the Referer decides.
    const res = await fetch(`${h.base}/trips/${id}`, { method: "DELETE", headers: { cookie: "sid=ana", referer: "https://evil.test/page" } });
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as { error: string }).error, "forbidden_origin");
    const form = await call(h, "/meter/1/reset", { cookie: "ana", method: "POST", headers: { "content-type": "text/plain" } });
    assert.equal(form.status, 415);
    assert.equal((await call(h, `/trips/${id}`, { cookie: "ana", method: "PATCH", headers: { "content-type": "text/plain" } })).status, 415);
    assert.equal(h.store.trip(id)!.note, "ida");
  });
});

test("editing a note changes only the note; km stays", async () => {
  await withApi(async (h) => {
    h.position.current = { km: 120, source: "device", positionId: 9, positionAt: null };
    const id = (await reset(h)).body.trip.id as number;
    const r = await call(h, `/trips/${id}`, { cookie: "one", method: "PATCH", body: { note: "vuelta" } });
    assert.equal(r.status, 200);
    assert.equal(r.body.note, "vuelta");
    assert.equal(r.body.km, 20);
    assert.equal((await call(h, `/trips/${id}`, { cookie: "ana", method: "PATCH", body: { note: "n".repeat(501) } })).status, 400);
    assert.equal((await call(h, `/trips/${id}`, { cookie: "ana", method: "PATCH", body: { km: 5 } })).status, 400);
    assert.equal((await call(h, "/trips/999", { cookie: "ana", method: "PATCH", body: { note: "x" } })).status, 404);
  });
});

test("soft delete: 204, the trip disappears from the list and a second delete is 404", async () => {
  await withApi(async (h) => {
    const id = (await reset(h)).body.trip.id as number;
    const list = () => call(h, "/trips?deviceIds=1&from=2026-03-01&to=2026-03-31", { cookie: "ana" });
    assert.equal((await list()).body.trips.length, 1);
    assert.equal((await call(h, `/trips/${id}`, { cookie: "ana", method: "DELETE" })).status, 204);
    assert.equal((await list()).body.trips.length, 0);
    assert.equal((await call(h, `/trips/${id}`, { cookie: "ana", method: "DELETE" })).status, 404);
  });
});

test("a user cannot edit or delete the trip of a device they cannot see", async () => {
  await withApi(async (h) => {
    h.store.seedMeter(2, { km: 1, source: "gps", positionId: 1, positionAt: null }, "2026-03-10T14:00:00.000Z");
    h.position.current = { km: 5, source: "gps", positionId: 2, positionAt: null };
    const id = (await reset(h, "ana", "2026-03-10T14:00:00.000Z", 2)).body.trip.id as number;
    assert.equal((await call(h, `/trips/${id}`, { cookie: "one", method: "PATCH", body: { note: "x" } })).status, 404);
    assert.equal((await call(h, `/trips/${id}`, { cookie: "one", method: "DELETE" })).status, 404);
  });
});

test("trips list: shape, canEdit per user", async () => {
  await withApi(async (h) => {
    await reset(h);
    const q = "/trips?deviceIds=1&from=2026-03-01&to=2026-03-31";
    const t = (await call(h, q, { cookie: "ana" })).body.trips[0];
    assert.deepEqual(Object.keys(t).sort(), ["canEdit", "clamped", "deviceId", "endedAt", "id", "km", "note", "source", "sourceMismatch", "startedAt", "userName"]);
    assert.equal(t.canEdit, true);
    assert.equal((await call(h, q, { cookie: "ro" })).body.trips[0].canEdit, false);
  });
});

test("range validation: bad dates, inverted ranges and bad device lists are 400 with a code", async () => {
  await withApi(async (h) => {
    const code = async (q: string) => {
      const r = await call(h, `/daily?${q}`, { cookie: "ana" });
      assert.equal(r.status, 400, q);
      return r.body.error as string;
    };
    assert.equal(await code("deviceIds=1&from=2026-03-01"), "invalid_range");
    assert.equal(await code("deviceIds=1&from=2026-02-30&to=2026-03-02"), "invalid_range");
    assert.equal(await code("deviceIds=1&from=2026-03-05&to=2026-03-01"), "invalid_range");
    assert.equal(await code("from=2026-03-01&to=2026-03-02"), "invalid_devices");
    assert.equal(await code("deviceIds=abc&from=2026-03-01&to=2026-03-02"), "invalid_devices");
    assert.equal(await code("deviceIds=1,-2&from=2026-03-01&to=2026-03-02"), "invalid_devices");
  });
});

test("range caps: 31 days for fleet or several devices, 366 for a single device", async () => {
  await withApi(async (h) => {
    const status = async (q: string) => call(h, `/daily?${q}`, { cookie: "ana" });
    const fleet = await status("deviceIds=all&from=2026-01-01&to=2026-02-14");
    assert.equal(fleet.status, 400);
    assert.equal(fleet.body.error, "range_too_large");
    assert.equal((await status("deviceIds=1,2&from=2026-01-01&to=2026-02-14")).status, 400);
    assert.equal((await status("deviceIds=all&from=2026-01-01&to=2026-01-31")).status, 200);
    assert.equal((await status("deviceIds=1&from=2025-03-01&to=2026-03-01")).status, 200);
    assert.equal((await status("deviceIds=1&from=2025-01-01&to=2026-01-02")).status, 400);
    assert.equal((await call(h, "/trips?deviceIds=all&from=2026-01-01&to=2026-02-14", { cookie: "ana" })).status, 400);
  });
});

test("daily km: single device, fleet scoped to the devices the user sees, lastClosedDate", async () => {
  await withApi(async (h) => {
    h.store.recordDay("2026-03-09", [{ deviceId: 1, km: 10, source: "summary" }, { deviceId: 2, km: 20, source: "summary" }, { deviceId: 3, km: 30, source: "summary" }], "2026-03-10T03:05:00.000Z");
    const q = "from=2026-03-09&to=2026-03-09";
    const one = await call(h, `/daily?deviceIds=1&${q}`, { cookie: "ana" });
    assert.deepEqual(one.body, { devices: [{ id: 1, name: "Unit 1" }], rows: [{ deviceId: 1, date: "2026-03-09", km: 10, source: "summary" }], lastClosedDate: "2026-03-09" });
    const fleet = await call(h, `/daily?deviceIds=all&${q}`, { cookie: "ana" });
    assert.deepEqual(fleet.body.rows.map((r: { deviceId: number }) => r.deviceId), [1, 2]);
    const scoped = await call(h, `/daily?deviceIds=all&${q}`, { cookie: "one" });
    assert.deepEqual(scoped.body.rows.map((r: { deviceId: number }) => r.deviceId), [1]);
  });
});

test("fleet trips are scoped to the visible devices", async () => {
  await withApi(async (h) => {
    h.store.seedMeter(2, { km: 1, source: "gps", positionId: 1, positionAt: null }, "2026-03-10T14:00:00.000Z");
    h.position.current = { km: 9, source: "gps", positionId: 2, positionAt: null };
    await reset(h, "ana", "2026-03-10T14:00:00.000Z", 2);
    h.position.current = { km: 120, source: "device", positionId: 9, positionAt: null };
    await reset(h);
    const all = (u: string) => call(h, `/trips?deviceIds=all&from=2026-03-01&to=2026-03-31`, { cookie: u });
    assert.equal((await all("ana")).body.trips.length, 2);
    assert.deepEqual((await all("one")).body.trips.map((t: { deviceId: number }) => t.deviceId), [1]);
  });
});

test("the Traccar traffic made for the user is GET only", async () => {
  await withApi(async (h) => {
    await call(h, "/meter/1", { cookie: "ana" });
    await reset(h);
    await call(h, "/daily?deviceIds=all&from=2026-03-01&to=2026-03-02", { cookie: "ana" });
    assert.ok(h.calls.length > 0);
    assert.ok(h.calls.every((c) => c.method === "GET"));
    assert.ok(h.calls.every((c) => c.path.startsWith("/api/session") || c.path.startsWith("/api/devices")));
  });
});

test("unknown routes and bad ids are 404/400", async () => {
  await withApi(async (h) => {
    assert.equal((await call(h, "/nope", { cookie: "ana" })).status, 404);
    assert.equal((await call(h, "/meter/abc", { cookie: "ana" })).status, 400);
    assert.equal((await call(h, "/trips/abc", { cookie: "ana", method: "DELETE" })).status, 400);
  });
});

test("health only matches the exact path: a trailing slash is not health", async () => {
  await withApi(async (h) => {
    assert.equal((await fetch(`${h.base}/health`)).status, 200);
    for (const p of ["/health/", "/health//"]) {
      const res = await fetch(`${h.base}${p}`);
      assert.equal(res.status, 404, p);
    }
  });
});

test("a trip on a device the user cannot see is 404, same as a missing trip (no id oracle)", async () => {
  await withApi(async (h) => {
    h.store.seedMeter(2, { km: 1, source: "gps", positionId: 1 }, "2026-03-10T14:00:00.000Z");
    h.position.current = { km: 5, source: "gps", positionId: 2, positionAt: null };
    const id = (await reset(h, "ana", "2026-03-10T14:00:00.000Z", 2)).body.trip.id as number;
    for (const m of ["PATCH", "DELETE"]) {
      const hidden = await call(h, `/trips/${id}`, { cookie: "one", method: m, body: m === "PATCH" ? { note: "x" } : undefined });
      const missing = await call(h, "/trips/9999", { cookie: "one", method: m, body: m === "PATCH" ? { note: "x" } : undefined });
      assert.equal(hidden.status, 404, m);
      assert.deepEqual(hidden.body, missing.body, m);
    }
    assert.equal(h.store.trip(id)!.note, "ida");
  });
});

test("a body over 8 KB is 413 and the server keeps working", async () => {
  await withApi(async (h) => {
    const res = await fetch(`${h.base}/meter/1/reset`, {
      method: "POST",
      headers: { cookie: "sid=ana", "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ expectedBaselineAt: "x", note: "n".repeat(20_000) }),
    });
    assert.equal(res.status, 413);
    assert.equal(((await res.json()) as { error: string }).error, "body_too_large");
    assert.equal((await call(h, "/meter/1", { cookie: "ana" })).status, 200);
  });
});

test("PATCH with extra keys is 400, and notes are trimmed before the 500 limit", async () => {
  await withApi(async (h) => {
    const id = (await reset(h)).body.trip.id as number;
    const patch = (body: unknown) => call(h, `/trips/${id}`, { cookie: "ana", method: "PATCH", body });
    assert.equal((await patch({ note: "x", km: 5 })).status, 400);
    assert.equal((await patch({ note: "n".repeat(501) })).status, 400);
    assert.equal((await patch({ note: ` ${"n".repeat(501)} ` })).status, 400);
    const padded = await patch({ note: `   ${"n".repeat(500)}   ` });
    assert.equal(padded.status, 200);
    assert.equal(padded.body.note.length, 500);
    assert.equal((await patch({ note: "   " })).body.note, null);
  });
});

test("the HTTP server has explicit request and header timeouts", async () => {
  await withApi(async (h) => {
    assert.equal(h.server.requestTimeout, 30_000);
    assert.equal(h.server.headersTimeout, 15_000);
  });
});

test("daily km is zero-filled for every visible device and date up to the last closed day", async () => {
  await withApi(async (h) => {
    h.store.recordDay("2026-02-28", [{ deviceId: 1, km: 5, source: "summary" }, { deviceId: 3, km: 99, source: "summary" }], "2026-03-01T03:05:00.000Z");
    h.store.recordDay("2026-03-02", [{ deviceId: 1, km: 9, source: "summary" }, { deviceId: 2, km: 4, source: "missing" }], "2026-03-03T03:05:00.000Z");
    const r = await call(h, "/daily?deviceIds=all&from=2026-02-27&to=2026-03-05", { cookie: "ana" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.devices, [{ id: 1, name: "Unit 1" }, { id: 2, name: "Unit 2" }]);
    assert.equal(r.body.lastClosedDate, "2026-03-02");
    assert.deepEqual(
      r.body.rows.map((x: { deviceId: number; date: string; km: number; source: string }) => `${x.date}/${x.deviceId}/${x.km}/${x.source}`),
      [
        "2026-02-27/1/0/none", "2026-02-27/2/0/none",
        "2026-02-28/1/5/summary", "2026-02-28/2/0/none",
        "2026-03-01/1/0/none", "2026-03-01/2/0/none",
        "2026-03-02/1/9/summary", "2026-03-02/2/4/missing",
      ],
    );
    const one = await call(h, "/daily?deviceIds=2&from=2026-03-02&to=2026-03-02", { cookie: "ana" });
    assert.deepEqual(one.body.devices, [{ id: 2, name: "Unit 2" }]);
    assert.equal(one.body.rows.length, 1);
  });
});

test("daily km with nothing closed yet has devices and no rows", async () => {
  await withApi(async (h) => {
    const r = await call(h, "/daily?deviceIds=all&from=2026-03-01&to=2026-03-05", { cookie: "ana" });
    assert.deepEqual(r.body, { devices: [{ id: 1, name: "Unit 1" }, { id: 2, name: "Unit 2" }], rows: [], lastClosedDate: null });
  });
});

test("trips by local day in a DST zone: 23:59:59.999, 00:00:00.000 and 00:00:00.001 around the boundaries", async () => {
  // America/Santiago starts DST on 2026-09-06 at 24:00 Saturday: local midnight does not exist, so that day begins at
  // 04:00Z (01:00 at -03:00). The previous days are at -04:00 and the next midnight (2026-09-07) is 03:00Z.
  await withApi(async (h) => {
    const ends = [
      "2026-09-06T03:59:59.999Z", // still Sep 5 (23:59:59.999 at -04:00)
      "2026-09-06T04:00:00.000Z", // first instant of Sep 6
      "2026-09-06T04:00:00.001Z",
      "2026-09-07T02:59:59.999Z", // last instant of Sep 6
      "2026-09-07T03:00:00.000Z", // Sep 7 00:00:00.000 at -03:00
      "2026-09-07T03:00:00.001Z",
    ];
    let baseline = h.store.meter(1)!.baselineAt;
    for (const endedAt of ends) {
      h.store.resetMeter({
        deviceId: 1,
        expectedBaselineAt: baseline,
        draft: { startedAt: baseline, endedAt, startKm: 0, endKm: 1, km: 1, source: "device", sourceMismatch: false, clamped: false, endedPositionAt: null },
        newBaseline: { km: 1, source: "device", positionId: 2 },
        at: endedAt,
        user: { id: 1, name: "Ana" },
        note: null,
      });
      baseline = endedAt;
    }
    const day = async (d: string) =>
      (await call(h, `/trips?deviceIds=1&from=${d}&to=${d}`, { cookie: "ana" })).body.trips.map((t: { endedAt: string }) => t.endedAt).reverse();
    assert.deepEqual(await day("2026-09-06"), ends.slice(1, 4));
    assert.deepEqual(await day("2026-09-07"), ends.slice(4));
    assert.deepEqual(await day("2026-09-05"), ends.slice(0, 1));
  }, { tz: "America/Santiago" });
});

test("writes re-resolve the session fresh: a revoked session gets 401 even if it is cached", async () => {
  await withApi(async (h) => {
    assert.equal((await call(h, "/meter/1", { cookie: "ana" })).status, 200); // caches the session
    delete USERS.ghost;
    USERS.ghost = { id: 9, name: "Ghost", devices: [1, 2] };
    try {
      const daily = () => call(h, "/daily?deviceIds=all&from=2026-03-01&to=2026-03-02", { cookie: "ghost" });
      assert.equal((await daily()).status, 200); // caches session and device list
      delete USERS.ghost; // revoked in Traccar
      assert.equal((await daily()).status, 200, "reads may use the cache");
      assert.equal((await reset(h, "ghost")).status, 401);
      assert.equal((await daily()).status, 401, "the failed fresh check evicted the cache");
    } finally {
      delete USERS.ghost;
    }
    assert.equal(h.store.trips([1], "2000-01-01T00:00:00.000Z", "2100-01-01T00:00:00.000Z").length, 0);
  });
});

test("writes re-check readonly and device access fresh", async () => {
  await withApi(async (h) => {
    const u: FakeUser = { id: 8, name: "Flip", devices: [1, 2] };
    USERS.flip = u;
    try {
      const id = (await reset(h, "flip")).body.trip.id as number;
      await call(h, "/meter/1", { cookie: "flip" }); // cached as writable
      u.readonly = true;
      const baselineAt = h.store.meter(1)!.baselineAt;
      assert.equal((await reset(h, "flip", baselineAt)).status, 403);
      u.readonly = false;
      assert.equal((await call(h, `/trips/${id}`, { cookie: "flip", method: "PATCH", body: { note: "x" } })).status, 200);
      u.devices = [2]; // lost device 1 while the list is cached
      assert.equal((await call(h, `/trips/${id}`, { cookie: "flip", method: "DELETE" })).status, 404);
      assert.equal((await reset(h, "flip", baselineAt)).status, 403);
    } finally {
      delete USERS.flip;
    }
  });
});

test("a reset invalidates the live cache: the next GET meter does not use the stale position", async () => {
  await withApi(async (h) => {
    h.clock.step = 0;
    h.position.current = { km: 100, source: "device", positionId: 5, positionAt: null };
    assert.equal((await call(h, "/meter/1", { cookie: "ana" })).body.currentKm, 100); // cached at 100
    h.position.current = { km: 130, source: "device", positionId: 6, positionAt: null };
    const r = await reset(h);
    assert.equal(r.status, 201);
    const m = (await call(h, "/meter/1", { cookie: "ana" })).body;
    assert.equal(m.currentKm, 130);
    assert.equal(m.partialKm, 0);
    assert.equal(m.clamped, false);
  });
});

test("deviceIds=all is capped at 500 visible devices", async () => {
  await withApi(async (h) => {
    const r = await call(h, "/daily?deviceIds=all&from=2026-03-01&to=2026-03-02", { cookie: "big" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "too_many_devices");
    assert.equal((await call(h, "/trips?deviceIds=all&from=2026-03-01&to=2026-03-02", { cookie: "big" })).status, 400);
    assert.equal((await call(h, "/daily?deviceIds=1,2&from=2026-03-01&to=2026-03-02", { cookie: "big" })).status, 200);
  });
});

test("GET meter: first read denied by Traccar answers 503 technical_token_no_access and seeds nothing", async () => {
  await withApi(async (h) => {
    h.position.fail = "denied";
    const m = await call(h, "/meter/1", { cookie: "ana" });
    assert.equal(m.status, 503);
    assert.equal(m.body.error, "technical_token_no_access");
    assert.equal(h.store.meter(1), null);
  }, { seed: false });
});

test("GET meter: access denied only on today's summary sets liveError technical_token_no_access", async () => {
  await withApi(async (h) => {
    h.today.fail = "denied";
    const m = await call(h, "/meter/1", { cookie: "ana" });
    assert.equal(m.status, 200);
    assert.equal(m.body.currentKm, 100);
    assert.equal(m.body.todayKm, null);
    assert.equal(m.body.liveError, "technical_token_no_access");
  });
});

test("GET idle lists the stored episodes of closed days and how many days each device has", async () => {
  await withApi(async (h) => {
    // El reloj del harness está el 10/03 a las 12:00 locales: el último día cerrado es el 09/03
    h.store.recordIdleDay(1, "2026-03-08", [{ startedAt: "2026-03-08T13:00:00.000Z", endedAt: "2026-03-08T13:20:00.000Z", durationMs: 1_200_000, lat: -34.5, lng: -58.7 }], "2026-03-09T03:05:00.000Z");
    h.store.recordIdleDay(1, "2026-03-09", [], "2026-03-10T03:05:00.000Z");
    h.store.recordIdleDay(2, "2026-03-09", [{ startedAt: "2026-03-09T15:00:00.000Z", endedAt: "2026-03-09T15:45:00.000Z", durationMs: 2_700_000, lat: -34.6, lng: -58.8 }], "2026-03-10T03:05:00.000Z");
    const res = await call(h, "/idle?deviceIds=1,2&from=2026-03-08&to=2026-03-10", { cookie: "ana" });
    assert.equal(res.status, 200);
    const body = res.body as { devices: { id: number; processedDays: number }[]; episodes: { deviceId: number; durationMs: number }[]; closedDays: number; lastClosedDate: string };
    assert.equal(body.closedDays, 2);
    assert.equal(body.lastClosedDate, "2026-03-09");
    assert.deepEqual(body.devices.map((d) => [d.id, d.processedDays]), [[1, 2], [2, 1]]);
    assert.deepEqual(body.episodes.map((e) => [e.deviceId, e.durationMs]), [[1, 1_200_000], [2, 2_700_000]]);
  });
});

test("GET idle checks the session and the devices like the other reports", async () => {
  await withApi(async (h) => {
    assert.equal((await call(h, "/idle?deviceIds=1&from=2026-03-01&to=2026-03-02")).status, 401);
    assert.equal((await call(h, "/idle?deviceIds=2&from=2026-03-01&to=2026-03-02", { cookie: "one" })).status, 403);
    assert.equal((await call(h, "/idle?deviceIds=1,2&from=2026-01-01&to=2026-02-14", { cookie: "ana" })).status, 400);
    const today = (await call(h, "/idle?deviceIds=1&from=2026-03-10&to=2026-03-10", { cookie: "ana" })).body as { closedDays: number; episodes: unknown[] };
    assert.deepEqual([today.closedDays, today.episodes.length], [0, 0]);
  });
});

test("GET idle/today computes the day so far, shares the Traccar read and does not reuse failures", async () => {
  await withApi(async (h) => {
    const at = (min: number, kmh: number) => ({ t: Date.parse("2026-03-10T12:00:00.000Z") + min * 60_000, kmh, ignition: true, lat: -34.5, lng: -58.7 });
    h.route.points = [at(0, 30), at(1, 0), at(4, 0), at(8, 0), at(9, 25)];
    h.route.fail = true;
    assert.equal((await call(h, "/idle/today/1", { cookie: "ana" })).status, 503);
    h.route.fail = false;
    const [a, b] = await Promise.all([call(h, "/idle/today/1", { cookie: "ana" }), call(h, "/idle/today/1", { cookie: "ana" })]);
    assert.equal(a.status, 200);
    assert.deepEqual(a.body, b.body);
    assert.equal(a.body.date, "2026-03-10");
    assert.deepEqual(a.body.episodes, [{ startedAt: "2026-03-10T12:01:00.000Z", endedAt: "2026-03-10T12:09:00.000Z", durationMs: 480_000 }]);
    assert.equal(h.route.calls.length, 2);
    assert.equal(h.route.calls[1]!.from.toISOString(), "2026-03-10T03:00:00.000Z");
    h.clock.t += 121_000;
    await call(h, "/idle/today/1", { cookie: "ana" });
    assert.equal(h.route.calls.length, 3);
  });
});

test("GET idle/today checks the session, the device and the id", async () => {
  await withApi(async (h) => {
    assert.equal((await call(h, "/idle/today/1")).status, 401);
    assert.equal((await call(h, "/idle/today/2", { cookie: "one" })).status, 403);
    assert.equal((await call(h, "/idle/today/x", { cookie: "ana" })).status, 400);
    assert.equal(h.route.calls.length, 0);
  });
});
