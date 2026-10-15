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
      const list = user.devices.filter((d) => id === null || String(d) === id).map((d) => ({ id: d }));
      return Response.json(list);
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { calls, user: createUserTraccar({ fetch: f, traccarUrl: "http://traccar.test" }) };
}

interface Harness {
  base: string;
  store: OdometerStore;
  position: { current: LatestPosition | null; fail: boolean; gate: Promise<void> | null };
  calls: { path: string; method: string | undefined }[];
}

async function withApi(
  fn: (h: Harness) => Promise<void>,
  opts: { token?: boolean; seed?: boolean } = {},
) {
  const store = new OdometerStore(":memory:");
  const traccar = fakeTraccar();
  const position: Harness["position"] = { current: { km: 100, source: "device", positionId: 5 }, fail: false, gate: null };
  let tick = Date.parse("2026-03-10T15:00:00.000Z");
  const reader =
    opts.token === false
      ? null
      : {
          async latestPosition() {
            if (position.gate) await position.gate;
            if (position.fail) throw new TraccarError("transient", "down", "/api/positions");
            return position.current;
          },
        };
  if (opts.seed !== false) {
    store.seedMeter(1, { km: 100, source: "device", positionId: 5 }, "2026-03-10T14:00:00.000Z");
  }
  const app = createApp({
    store,
    scheduler: disabledScheduler("no_token", () => {}),
    user: traccar.user,
    reader,
    publicUrl: ORIGIN,
    tz: TZ,
    now: () => new Date((tick += 1000)),
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  try {
    await fn({ base: `http://127.0.0.1:${(app.address() as AddressInfo).port}/odometer-api`, store, position, calls: traccar.calls });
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

test("GET meter returns the shared baseline and canReset per user", async () => {
  await withApi(async (h) => {
    const ana = await call(h, "/meter/1", { cookie: "ana" });
    assert.equal(ana.status, 200);
    assert.deepEqual(ana.body, { deviceId: 1, baselineKm: 100, baselineSource: "device", baselineAt: "2026-03-10T14:00:00.000Z", canReset: true });
    assert.equal((await call(h, "/meter/1", { cookie: "ro" })).body.canReset, false);
    assert.equal((await call(h, "/meter/1", { cookie: "dro" })).body.canReset, false);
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
    h.position.current = { km: 7, source: "gps", positionId: 1 };
    const r = await call(h, "/meter/2", { cookie: "ana" });
    assert.equal(r.body.baselineKm, 7);
    assert.equal(r.body.baselineSource, "gps");
  });
});

test("without the technical token a missing meter is a clear 503, an existing one is still served", async () => {
  await withApi(async (h) => {
    const missing = await call(h, "/meter/2", { cookie: "ana" });
    assert.equal(missing.status, 503);
    assert.equal(missing.body.error, "technical_token_missing");
    assert.equal((await call(h, "/meter/1", { cookie: "ana" })).status, 200);
    const r = await reset(h);
    assert.equal(r.status, 503);
    assert.equal(r.body.error, "technical_token_missing");
    assert.equal(h.store.meter(1)!.baselineAt, "2026-03-10T14:00:00.000Z");
  }, { token: false });
});

test("reset closes the open segment as a trip and opens a new baseline", async () => {
  await withApi(async (h) => {
    h.position.current = { km: 130.5, source: "device", positionId: 9 };
    const r = await reset(h);
    assert.equal(r.status, 201);
    assert.equal(r.body.trip.km, 30.5);
    assert.equal(r.body.trip.userName, "Ana");
    assert.equal(r.body.trip.note, "ida");
    assert.equal(r.body.trip.canEdit, true);
    assert.equal(r.body.trip.startedAt, "2026-03-10T14:00:00.000Z");
    assert.equal(r.body.meter.baselineKm, 130.5);
    assert.notEqual(r.body.meter.baselineAt, "2026-03-10T14:00:00.000Z");
    assert.equal(r.body.meter.canReset, true);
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
    h.position.current = { km: 120, source: "device", positionId: 9 };
    const a = reset(h);
    const b = reset(h, "ana");
    await new Promise((r) => setTimeout(r, 50));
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
    h.position.current = { km: 120, source: "device", positionId: 9 };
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
    h.store.seedMeter(2, { km: 1, source: "gps", positionId: 1 }, "2026-03-10T14:00:00.000Z");
    h.position.current = { km: 5, source: "gps", positionId: 2 };
    const id = (await reset(h, "ana", "2026-03-10T14:00:00.000Z", 2)).body.trip.id as number;
    assert.equal((await call(h, `/trips/${id}`, { cookie: "one", method: "PATCH", body: { note: "x" } })).status, 403);
    assert.equal((await call(h, `/trips/${id}`, { cookie: "one", method: "DELETE" })).status, 403);
  });
});

test("trips list: shape, canEdit per user", async () => {
  await withApi(async (h) => {
    await reset(h);
    const q = "/trips?deviceIds=1&from=2026-03-01&to=2026-03-31";
    const t = (await call(h, q, { cookie: "ana" })).body.trips[0];
    assert.deepEqual(Object.keys(t).sort(), ["canEdit", "deviceId", "endedAt", "id", "km", "note", "source", "sourceMismatch", "startedAt", "userName"]);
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
    const q = "from=2026-03-01&to=2026-03-09";
    const one = await call(h, `/daily?deviceIds=1&${q}`, { cookie: "ana" });
    assert.deepEqual(one.body, { rows: [{ deviceId: 1, date: "2026-03-09", km: 10, source: "summary" }], lastClosedDate: "2026-03-09" });
    const fleet = await call(h, `/daily?deviceIds=all&${q}`, { cookie: "ana" });
    assert.deepEqual(fleet.body.rows.map((r: { deviceId: number }) => r.deviceId), [1, 2]);
    const scoped = await call(h, `/daily?deviceIds=all&${q}`, { cookie: "one" });
    assert.deepEqual(scoped.body.rows.map((r: { deviceId: number }) => r.deviceId), [1]);
  });
});

test("fleet trips are scoped to the visible devices", async () => {
  await withApi(async (h) => {
    h.store.seedMeter(2, { km: 1, source: "gps", positionId: 1 }, "2026-03-10T14:00:00.000Z");
    h.position.current = { km: 9, source: "gps", positionId: 2 };
    await reset(h, "ana", "2026-03-10T14:00:00.000Z", 2);
    h.position.current = { km: 120, source: "device", positionId: 9 };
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
