import { test } from "node:test";
import assert from "node:assert/strict";
import { PositionsError } from "../src/positions";
import type { PositionInput } from "../src/tripsnapshot";
import { COOKIES, NOW, deferred, withApp, type Harness } from "./helpers";

const { w, r, x } = COOKIES;
const P = "/docs-api";
const START = "2026-10-28T10:00:00.000Z";
const cold = { product: "Vacuna", quantity: 10, tempMin: 2, tempMax: 8 };

/** One position every 5 minutes from START to NOW with the given temperature (and a rising odometer). */
function series(temp: string | number, every = 5): PositionInput[] {
  const out: PositionInput[] = [];
  const span = (NOW.getTime() - Date.parse(START)) / 60_000;
  for (let m = 0, i = 0; m <= span; m += every, i++) {
    out.push({ id: i + 1, fixTime: new Date(Date.parse(START) + m * 60_000).toISOString(), latitude: -34, longitude: -58, attributes: { temp1: temp, totalDistance: 100_000 + i * 100 } });
  }
  return out;
}

async function openWith(h: Harness, lines: unknown[] = [cold]) {
  const trip = (await h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: { startedAt: START } })).json;
  const remito = (await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R-1", customer: "ACME", lines } })).json;
  return { trip, remito };
}
const close = (h: Harness, id: number, body: unknown = {}, cookie: string = w) => h.call("POST", `${P}/trips/${id}/close`, { cookie, body });

test("close guards: session, readonly, CSRF, invisible device", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    assert.equal((await h.call("POST", `${P}/trips/${trip.id}/close`, { body: {} })).status, 401);
    const ro = await close(h, trip.id, {}, r);
    assert.equal(ro.status, 403);
    assert.deepEqual(ro.json, { error: "readonly" });
    const csrf = await h.call("POST", `${P}/trips/${trip.id}/close`, { cookie: w, body: {}, headers: { origin: "https://evil.test" } });
    assert.equal(csrf.status, 403);
    assert.equal((await close(h, trip.id, {}, x)).status, 404);
    const hidden = h.store.trips.open({ deviceId: 3, startedAt: START, userId: 1 }, NOW);
    assert.equal((await close(h, hidden.id)).status, 404);
    assert.equal((await close(h, 9999)).status, 404);
    assert.equal((await h.call("POST", `${P}/trips/abc/close`, { cookie: w, body: {} })).status, 400);
    assert.equal((await h.call("GET", `${P}/trips/${trip.id}/close`, { cookie: w })).status, 404);
    assert.equal(h.positions.calls.length, 0);
    assert.equal(h.store.trips.get(trip.id)!.closedAt, null);
  });
});

test("close happy path: reads with the caller's cookie, stores verdict, distance, coverage and a frozen snapshot", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    const res = await close(h, trip.id);
    assert.equal(res.status, 200);
    assert.deepEqual(h.positions.calls, [{ cookie: w, deviceId: 1, startedAt: START, endedAt: NOW.toISOString() }]);
    const t = res.json;
    assert.equal(t.closedAt, NOW.toISOString());
    assert.equal(t.closedBy, 10);
    assert.equal(t.verdict, "compliant");
    assert.equal(t.distanceM, 6000); // 60 steps of 100 m
    assert.ok(t.coverage > 0.95);
    assert.equal(t.snapshotVersion, 1);
    assert.equal(t.snapshot.summary.positions, 61);
    assert.equal(t.snapshot.summary.km, 6);
    assert.ok(t.snapshot.summary.temp.buckets.length > 0);
    assert.equal(t.snapshot.lines[0].verdict, "compliant");
    assert.equal("segments" in t.snapshot, false);
    assert.equal("distinct" in t.snapshot, false);
    assert.equal("segments" in t.snapshot.summary, false);
    // Persisted: a later read returns the same frozen data.
    const again = (await h.call("GET", `${P}/trips/${trip.id}`, { cookie: w })).json.trip;
    assert.equal(again.verdict, "compliant");
    assert.deepEqual(again.snapshot, t.snapshot);
  });
});

test("close verdicts: deviation, insufficient coverage, not applicable and missing distance", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(12);
    assert.equal((await close(h, trip.id)).json.verdict, "deviation");
  });
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5).slice(0, 5); // only the first 20 min of a 5 h trip
    const res = await close(h, trip.id);
    assert.equal(res.json.verdict, "insufficient_coverage");
    assert.ok(res.json.coverage < 0.8);
  });
  await withApp(async (h) => {
    const { trip } = await openWith(h, [{ product: "Caja", quantity: 1 }]);
    h.positions.window = series(5).map((p) => ({ ...p, attributes: { temp1: 5 } })); // no odometer
    const res = await close(h, trip.id);
    assert.equal(res.json.verdict, "not_applicable");
    assert.equal(res.json.distanceM, null);
    assert.equal(res.json.snapshot.summary.km, null);
  });
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    assert.equal((await close(h, trip.id)).json.verdict, "no_data"); // trip with no positions at all
  });
});

test("a reader error writes nothing: the trip stays open and the error is mapped", async () => {
  const cases: [PositionsError["kind"], number, unknown][] = [
    ["unauthorized", 401, { error: "unauthorized" }],
    ["not_found", 404, { error: "not_found" }],
    ["unavailable", 503, { error: "traccar_unavailable" }],
    ["trip_too_long", 422, { errors: [{ code: "trip_too_long", field: "endedAt" }] }],
  ];
  for (const [kind, status, body] of cases) {
    await withApp(async (h) => {
      const { trip } = await openWith(h);
      h.positions.error = new PositionsError(kind, "boom");
      const res = await close(h, trip.id);
      assert.equal(res.status, status, kind);
      assert.deepEqual(res.json, body, kind);
      const after = h.store.trips.get(trip.id)!;
      assert.equal(after.closedAt, null);
      assert.equal(after.verdict, null);
      assert.equal(after.snapshot, null);
      // The trip is still editable and can be closed once Traccar is back.
      h.positions.error = null;
      h.positions.window = series(5);
      assert.equal((await close(h, trip.id)).status, 200);
    });
  }
});

test("without a positions reader closing answers 503 and writes nothing", async () => {
  await withApp(
    async (h) => {
      const { trip } = await openWith(h);
      const res = await close(h, trip.id);
      assert.equal(res.status, 503);
      assert.equal(h.store.trips.get(trip.id)!.closedAt, null);
    },
    { deps: { positions: undefined } },
  );
});

test("closing twice: the second is 409 trip_closed and never reads Traccar", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    assert.equal((await close(h, trip.id)).status, 200);
    const again = await close(h, trip.id);
    assert.equal(again.status, 409);
    assert.deepEqual(again.json, { error: "trip_closed" });
    assert.equal(h.positions.calls.length, 1);
  });
});

test("a second close of the same trip while one is reading is 409 close_in_progress and never reads Traccar", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    const gate = deferred();
    h.positions.gate = gate.promise;
    const first = close(h, trip.id);
    await h.positions.reached(1);
    const second = await close(h, trip.id);
    assert.equal(second.status, 409);
    assert.deepEqual(second.json, { error: "close_in_progress" });
    assert.equal(h.positions.calls.length, 1);
    gate.resolve();
    assert.equal((await first).status, 200);
    assert.equal(h.store.trips.get(trip.id)!.verdict, "compliant");
    // Released: the trip is closed now, so a third attempt is the plain 409.
    assert.deepEqual((await close(h, trip.id)).json, { error: "trip_closed" });
  });
});

test("too many closes at once: the extra one is 503 close_busy without reading Traccar, and capacity is released", async () => {
  await withApp(
    async (h) => {
      const a = (await openWith(h)).trip;
      const b = (await h.call("POST", `${P}/devices/2/trips`, { cookie: w, body: { startedAt: START } })).json;
      h.positions.window = series(5);
      const gate = deferred();
      h.positions.gate = gate.promise;
      const first = close(h, a.id);
      await h.positions.reached(1);
      const busy = await close(h, b.id);
      assert.equal(busy.status, 503);
      assert.deepEqual(busy.json, { error: "close_busy" });
      assert.equal(h.positions.calls.length, 1);
      assert.equal(h.store.trips.get(b.id)!.closedAt, null);
      gate.resolve();
      assert.equal((await first).status, 200);
      h.positions.gate = null;
      assert.equal((await close(h, b.id)).status, 200);
    },
    { deps: { limits: { maxCloses: 1 } } },
  );
});

test("a failed close releases its slot: the same trip can be closed again", async () => {
  await withApp(
    async (h) => {
      const { trip } = await openWith(h);
      h.positions.error = new PositionsError("unavailable", "boom");
      assert.equal((await close(h, trip.id)).status, 503);
      h.positions.error = null;
      h.positions.window = series(5);
      assert.equal((await close(h, trip.id)).status, 200);
    },
    { deps: { limits: { maxCloses: 1 } } },
  );
});

test("a client that disconnects mid-read aborts the read, writes nothing and frees the slot", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    const gate = deferred();
    h.positions.gate = gate.promise;
    const ctrl = new AbortController();
    const sent = fetch(`${h.base}${P}/trips/${trip.id}/close`, {
      method: "POST",
      headers: { origin: "https://gps.test", cookie: w, "content-type": "application/json" },
      body: "{}",
      signal: ctrl.signal,
    }).catch(() => "aborted");
    await h.positions.reached(1);
    assert.equal(h.positions.signals[0]!.aborted, false);
    ctrl.abort();
    assert.equal(await sent, "aborted");
    await h.positions.settled(1);
    assert.equal(h.positions.signals[0]!.aborted, true);
    assert.deepEqual(h.positions.outcomes, ["aborted"]);
    await h.logged("docs.trip.close_failed");
    const failure = h.entries.find((l) => l.event === "docs.trip.close_failed")!;
    assert.equal(failure.fields?.kind, "aborted");
    const after = h.store.trips.get(trip.id)!;
    assert.equal(after.closedAt, null);
    assert.equal(after.snapshot, null);
    // The slot is free again.
    gate.resolve();
    assert.equal((await close(h, trip.id)).status, 200);
  });
});

test("lines edited while positions are being read are evaluated as stored at commit", async () => {
  await withApp(async (h) => {
    const { trip, remito } = await openWith(h); // range 2..8
    h.positions.window = series(12);
    const gate = deferred();
    h.positions.gate = gate.promise;
    const pending = close(h, trip.id);
    await h.positions.reached(1);
    const patch = await h.call("PATCH", `${P}/remitos/${remito.id}`, { cookie: w, body: { lines: [{ product: "Congelado", quantity: 1, tempMin: 10, tempMax: 14 }] } });
    assert.equal(patch.status, 200);
    gate.resolve();
    const res = await pending;
    assert.equal(res.status, 200);
    assert.equal(res.json.verdict, "compliant"); // 12 is inside the NEW range
    assert.equal(res.json.snapshot.lines.length, 1);
    assert.equal(res.json.snapshot.lines[0].lineId, patch.json.lines[0].id);
  });
});

test("close accepts an earlier endedAt and validates it", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    const bad = await close(h, trip.id, { endedAt: "2026-10-28T09:00:00Z" });
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.json, { errors: [{ code: "before_start", field: "endedAt" }] });
    const future = await close(h, trip.id, { endedAt: "2026-10-29T09:00:00Z" });
    assert.deepEqual(future.json, { errors: [{ code: "in_future", field: "endedAt" }] });
    assert.equal(h.positions.calls.length, 0);
    const ok = await close(h, trip.id, { endedAt: "2026-10-28T13:00:00Z" });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.closedAt, "2026-10-28T13:00:00.000Z");
    assert.equal(h.positions.calls[0]!.endedAt, "2026-10-28T13:00:00.000Z");
  });
});

test("a trip longer than 7 days is 422 trip_too_long and Traccar is not read", async () => {
  await withApp(async (h) => {
    const old = h.store.trips.open({ deviceId: 1, startedAt: "2026-10-10T10:00:00.000Z", userId: 1 }, NOW);
    const res = await close(h, old.id);
    assert.equal(res.status, 422);
    assert.deepEqual(res.json, { errors: [{ code: "trip_too_long", field: "endedAt" }] });
    assert.equal(h.positions.calls.length, 0);
    assert.equal(h.store.trips.get(old.id)!.closedAt, null);
  });
});

test("closing needs fresh device visibility", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.user.calls.length = 0;
    await close(h, trip.id);
    assert.ok(h.user.calls.some((c) => c.fn === "canSeeDevice" && c.deviceId === 1 && c.fresh));
  });
});

const closeLogs = (h: Harness) => h.entries.filter((e) => e.event.startsWith("docs.trip.close"));

test("a successful close logs close_started then closed with duration, windows, buckets and verdict", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    assert.equal((await close(h, trip.id)).status, 200);
    const logs = closeLogs(h);
    assert.deepEqual(logs.map((l) => l.event), ["docs.trip.close_started", "docs.trip.closed"]);
    assert.deepEqual(logs[0]!.fields, { tripId: trip.id, deviceId: 1, userId: 10 });
    const done = logs[1]!;
    assert.equal(done.level, "info");
    assert.equal(done.fields?.verdict, "compliant");
    assert.equal(done.fields?.windows, 1);
    assert.ok((done.fields?.buckets as number) > 0);
    assert.ok(typeof done.fields?.durationMs === "number" && (done.fields.durationMs as number) >= 0);
  });
});

test("every failure path logs close_failed with kind, status and duration", async () => {
  const failed = (h: Harness) => closeLogs(h).filter((l) => l.event === "docs.trip.close_failed");
  const expectFailure = (h: Harness, kind: string, status: number) => {
    const f = failed(h);
    assert.equal(f.length, 1, kind);
    assert.equal(f[0]!.fields?.kind, kind);
    assert.equal(f[0]!.fields?.status, status);
    assert.ok(typeof f[0]!.fields?.durationMs === "number", kind);
  };
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.error = new PositionsError("unavailable", "boom");
    await close(h, trip.id);
    expectFailure(h, "unavailable", 503);
  });
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.error = new PositionsError("unauthorized", "boom");
    await close(h, trip.id);
    expectFailure(h, "unauthorized", 401);
  });
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    await close(h, trip.id);
    h.entries.length = 0;
    await close(h, trip.id);
    expectFailure(h, "trip_closed", 409);
  });
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    await close(h, trip.id, { endedAt: "2026-10-28T09:00:00Z" });
    expectFailure(h, "before_start", 400);
  });
  await withApp(async (h) => {
    const old = h.store.trips.open({ deviceId: 1, startedAt: "2026-10-10T10:00:00.000Z", userId: 1 }, NOW);
    await close(h, old.id);
    expectFailure(h, "trip_too_long", 422);
  });
  await withApp(
    async (h) => {
      const { trip } = await openWith(h);
      await close(h, trip.id);
      expectFailure(h, "upstream_unavailable", 503);
    },
    { deps: { positions: undefined } },
  );
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    const gate = deferred();
    h.positions.gate = gate.promise;
    const first = close(h, trip.id);
    await h.positions.reached(1);
    await close(h, trip.id);
    expectFailure(h, "close_in_progress", 409);
    gate.resolve();
    await first;
  });
  await withApp(
    async (h) => {
      const a = (await openWith(h)).trip;
      const b = (await h.call("POST", `${P}/devices/2/trips`, { cookie: w, body: { startedAt: START } })).json;
      const gate = deferred();
      h.positions.gate = gate.promise;
      const first = close(h, a.id);
      await h.positions.reached(1);
      await close(h, b.id);
      expectFailure(h, "close_busy", 503);
      gate.resolve();
      await first;
    },
    { deps: { limits: { maxCloses: 1 } } },
  );
});

test("close logs never carry the cookie", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.error = new PositionsError("unavailable", "boom");
    await close(h, trip.id);
    h.positions.error = null;
    await close(h, trip.id);
    assert.ok(closeLogs(h).length >= 4);
    assert.ok(!JSON.stringify(h.entries).includes("JSESSIONID"));
  });
});
