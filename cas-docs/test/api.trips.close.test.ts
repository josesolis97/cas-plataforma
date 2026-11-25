import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_TRIP_MS, PositionsError, TOTAL_BUDGET_MS } from "../src/positions";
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
    assert.equal(t.snapshotVersion, 2);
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

const FILE_ID = "33333333-3333-4333-8333-333333333333";

test("DELETE of the trip while its close is reading: the close is 404, no row and no orphan file is left", async () => {
  await withApp(async (h) => {
    const { trip, remito } = await openWith(h);
    h.store.trips.addFile(remito.id, { id: FILE_ID, name: "a.pdf", mime: "application/pdf", size: 5 }, 1, NOW);
    const dropped: string[] = [];
    h.files.remove = async (id: string) => void dropped.push(id);
    h.positions.window = series(5);
    const gate = deferred();
    h.positions.gate = gate.promise;
    const pending = close(h, trip.id);
    await h.positions.reached(1);
    assert.equal((await h.call("DELETE", `${P}/trips/${trip.id}`, { cookie: w })).status, 204);
    gate.resolve();
    const res = await pending;
    assert.equal(res.status, 404);
    assert.equal(h.store.trips.get(trip.id), null);
    assert.equal(h.store.trips.getRemito(remito.id), null);
    assert.deepEqual(dropped, [FILE_ID]);
    assert.deepEqual(h.store.trips.list(1), []);
  });
});

test("a remito added while the close is reading counts at commit", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h); // 2..8, compliant with 5 degrees
    h.positions.window = series(5);
    const gate = deferred();
    h.positions.gate = gate.promise;
    const pending = close(h, trip.id);
    await h.positions.reached(1);
    const added = await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R-2", customer: "Beta", lines: [{ product: "Congelado", quantity: 1, tempMin: 10, tempMax: 14 }] } });
    assert.equal(added.status, 201);
    gate.resolve();
    const res = await pending;
    assert.equal(res.status, 200);
    assert.equal(res.json.verdict, "deviation"); // 5 is outside the NEW line's 10..14
    assert.deepEqual(res.json.snapshot.lines.map((l: { verdict: string }) => l.verdict).sort(), ["compliant", "deviation"]);
  });
});

test("a remito deleted while the close is reading no longer counts at commit", async () => {
  await withApp(async (h) => {
    const { trip, remito } = await openWith(h, [{ product: "Frio", quantity: 1, tempMin: 20, tempMax: 30 }]); // 12 would deviate
    h.store.trips.addRemito(trip.id, { number: "R-2", customer: "Beta", lines: [{ product: "Fresco", quantity: 1, tempMin: 10, tempMax: 14 }] }, 1, NOW);
    h.positions.window = series(12);
    const gate = deferred();
    h.positions.gate = gate.promise;
    const pending = close(h, trip.id);
    await h.positions.reached(1);
    assert.equal((await h.call("DELETE", `${P}/remitos/${remito.id}`, { cookie: w })).status, 204);
    gate.resolve();
    const res = await pending;
    assert.equal(res.status, 200);
    assert.equal(res.json.verdict, "compliant");
    assert.equal(res.json.snapshot.lines.length, 1);
  });
});

test("a zero-length trip (endedAt == startedAt) closes with finite numbers and a sane verdict", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = [{ id: 1, fixTime: START, latitude: -34, longitude: -58, attributes: { temp1: 5, totalDistance: 100_000 } }];
    const res = await close(h, trip.id, { endedAt: START });
    assert.equal(res.status, 200);
    assert.equal(res.json.closedAt, START);
    assert.equal(res.json.coverage, 0);
    assert.equal(res.json.verdict, "insufficient_coverage");
    assert.equal(res.json.distanceM, 0);
    const t = res.json.snapshot.summary.temp;
    assert.deepEqual([t.coveredMinutes, t.gapMinutes, t.coverage], [0, 0, 0]);
    assert.ok(!JSON.stringify(res.json).includes("null,null,null") && Number.isFinite(res.json.coverage));
    assert.equal(h.positions.calls[0]!.startedAt, h.positions.calls[0]!.endedAt);
  });
});

test("a trip of exactly 7 days closes; one millisecond more is 422", async () => {
  await withApp(async (h) => {
    const exact = h.store.trips.open({ deviceId: 1, startedAt: new Date(NOW.getTime() - MAX_TRIP_MS).toISOString(), userId: 1 }, NOW);
    h.positions.window = series(5);
    assert.equal((await close(h, exact.id)).status, 200);
  });
  await withApp(async (h) => {
    const over = h.store.trips.open({ deviceId: 1, startedAt: new Date(NOW.getTime() - MAX_TRIP_MS - 1).toISOString(), userId: 1 }, NOW);
    const res = await close(h, over.id);
    assert.equal(res.status, 422);
    assert.deepEqual(res.json, { errors: [{ code: "trip_too_long", field: "endedAt" }] });
    assert.equal(h.positions.calls.length, 0);
  });
});

test("a trip without remitos closes as not_applicable with no line results", async () => {
  await withApp(async (h) => {
    const trip = (await h.call("POST", `${P}/devices/1/trips`, { cookie: w, body: { startedAt: START } })).json;
    h.positions.window = series(5);
    const res = await close(h, trip.id);
    assert.equal(res.status, 200);
    assert.equal(res.json.verdict, "not_applicable");
    assert.deepEqual(res.json.snapshot.lines, []);
    assert.ok(res.json.snapshot.summary.temp.buckets.length > 0);
  });
});

test("an odometer that goes backwards stores distance_m as NULL and says why", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5).map((p, i) => ({ ...p, attributes: { ...p.attributes, totalDistance: 100_000 - i * 100 } }));
    const res = await close(h, trip.id);
    assert.equal(res.status, 200);
    assert.equal(res.json.distanceM, null);
    assert.equal(res.json.snapshot.summary.km, null);
    assert.equal(res.json.snapshot.summary.kmUnavailable, "distance_inconsistent");
    assert.equal(h.store.trips.get(trip.id)!.distanceM, null);
  });
});

test("an unexpected error while folding is 500, writes nothing and frees the slot", async () => {
  await withApp(
    async (h) => {
      const { trip } = await openWith(h);
      h.positions.error = new TypeError("fold blew up");
      const res = await close(h, trip.id);
      assert.equal(res.status, 500);
      assert.deepEqual(res.json, { error: "internal" });
      const after = h.store.trips.get(trip.id)!;
      assert.deepEqual([after.closedAt, after.verdict, after.snapshot], [null, null, null]);
      assert.ok(h.entries.some((e) => e.event === "docs.trip.close_failed" && e.fields?.kind === "internal" && e.level === "error"));
      h.positions.error = null;
      h.positions.window = series(5);
      assert.equal((await close(h, trip.id)).status, 200);
    },
    { deps: { limits: { maxCloses: 1 } } },
  );
});

test("the positions budget plus a margin stays below the proxy read timeout, or nginx would cut the close first", () => {
  const conf = readFileSync(join(process.cwd(), "..", "frontend", "nginx.conf"), "utf8");
  const block = /location \/docs-api\/ \{[^}]*\}/.exec(conf)?.[0] ?? "";
  const seconds = Number(/proxy_read_timeout\s+(\d+)s;/.exec(block)?.[1]);
  assert.ok(Number.isFinite(seconds), "docs-api proxy_read_timeout not found in frontend/nginx.conf");
  const MARGIN_MS = 30_000; // folding, the write transaction and the network round trip after the last window
  assert.ok(TOTAL_BUDGET_MS + MARGIN_MS < seconds * 1000, `${TOTAL_BUDGET_MS} ms + ${MARGIN_MS} ms must be < ${seconds * 1000} ms`);
});

// --- trip stops at close ---
const stopIn = (n: number) => ({ geofenceId: n, name: `Inside ${n}`, area: "CIRCLE (-34 -58, 200)", shape: "circle" as const });
const stopFar = (n: number) => ({ geofenceId: n, name: `Far ${n}`, area: "CIRCLE (-30 -50, 100)", shape: "circle" as const });
const stopLine = (n: number) => ({ geofenceId: n, name: `Line ${n}`, area: "LINESTRING (-34 -58, -34.1 -58.1)", shape: null });

test("close composes the stops fold in the same pass: v2 snapshot with a stops section, no extra Traccar call", async () => {
  await withApp(async (h) => {
    const { trip, remito } = await openWith(h);
    const t = h.store.trips;
    const a = t.addStop(trip.id, stopIn(1), 10, NOW)!;
    t.addStop(trip.id, stopFar(2), 10, NOW);
    t.addStop(trip.id, stopLine(3), 10, NOW);
    t.setRemitoStop(remito.id, a.id);
    h.positions.window = series(5);
    const res = await close(h, trip.id);
    assert.equal(res.status, 200);
    assert.equal(h.positions.calls.length, 1);
    assert.equal(res.json.snapshotVersion, 2);
    assert.equal(res.json.verdict, "compliant", "stop results never change the trip verdict");
    const s = res.json.snapshot.stops;
    assert.equal(s.minDwellMinutes, 2);
    assert.equal(s.mergeGapMinutes, 10);
    assert.deepEqual(s.items.map((i: any) => [i.name, i.status]), [["Inside 1", "visited"], ["Far 2", "not_visited"], ["Line 3", "unsupported_geometry"]]);
    const first = s.items[0];
    assert.equal(first.stopId, a.id);
    assert.equal(first.visitCount, 1);
    assert.equal(first.totalDwellMinutes, 300);
    assert.equal(first.firstArrival, START);
    assert.equal(first.temp.min, 5);
    assert.deepEqual(first.linkedRemitoIds, [remito.id]);
    assert.equal(res.json.snapshot.summary.positions, 61);
    await h.logged("docs.trip.closed");
    const logged = h.entries.find((l) => l.event === "docs.trip.closed")!;
    assert.deepEqual(logged.fields?.stops, { visited: 1, not_visited: 1, insufficient_data: 0, unsupported_geometry: 1 });
  });
});

test("a trip without stops closes as v2 with an empty stops section", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.positions.window = series(5);
    const res = await close(h, trip.id);
    assert.equal(res.json.snapshotVersion, 2);
    assert.deepEqual(res.json.snapshot.stops, { minDwellMinutes: 2, mergeGapMinutes: 10, outOfSequence: [], items: [] });
  });
});

test("stop temperatures never change the trip verdict: a visited stop (with junk readings in its stay) leaves a compliant trip compliant and its lines unchanged", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    // The unit sits at the far depot for the whole trip except a 20 minute stay at the stop, where the sensor reports junk.
    const stopAt = stopIn(1);
    const window = series(5).map((p, i) => (i >= 20 && i <= 24 ? { ...p, attributes: { ...p.attributes, temp1: "0000" } } : { ...p, latitude: -30, longitude: -50 }));
    for (const p of window) if (p.attributes?.temp1 === "0000") Object.assign(p, { latitude: -34, longitude: -58 });
    h.positions.window = window;
    const without = await close(h, trip.id);
    assert.equal(without.json.verdict, "compliant");

    const second = await openWith(h);
    h.store.trips.addStop(second.trip.id, stopAt, 10, NOW);
    h.positions.window = window;
    const withStop = await close(h, second.trip.id);
    const item = withStop.json.snapshot.stops.items[0];
    assert.equal(item.status, "visited");
    assert.ok(item.temp, "the stop carries its own informational summary");
    assert.equal(withStop.json.verdict, without.json.verdict);
    assert.deepEqual(withStop.json.snapshot.lines.map((l: any) => [l.verdict, l.minutesOutOfRange]), without.json.snapshot.lines.map((l: any) => [l.verdict, l.minutesOutOfRange]));
  });
});

test("zero positions: stops are insufficient_data (unsupported stays unsupported) and the close still succeeds", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.store.trips.addStop(trip.id, stopIn(1), 10, NOW);
    h.store.trips.addStop(trip.id, stopLine(2), 10, NOW);
    h.positions.window = [];
    const res = await close(h, trip.id);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.snapshot.stops.items.map((i: any) => i.status), ["insufficient_data", "unsupported_geometry"]);
    assert.equal(res.json.verdict, "no_data");
  });
});

test("the minimum dwell comes from the configured value", async () => {
  await withApp(
    async (h) => {
      const { trip } = await openWith(h);
      h.store.trips.addStop(trip.id, stopIn(1), 10, NOW);
      h.positions.window = series(5);
      const res = await close(h, trip.id);
      assert.equal(res.json.snapshot.stops.minDwellMinutes, 30);
      assert.equal(res.json.snapshot.stops.items[0].status, "visited");
    },
    { deps: { stopMinDwellMs: 30 * 60_000 } },
  );
});

test("stops_changed: a stop added, removed or reordered, or a link changed, while positions are read refuses the close and a retry works", async () => {
  const cases: [string, (h: Harness, tripId: number, remitoId: number, stopIds: number[]) => void][] = [
    ["added", (h, t) => void h.store.trips.addStop(t, stopFar(9), 10, NOW)],
    ["removed", (h, t, _r, s) => void h.store.trips.removeStop(t, s[1]!)],
    ["reordered", (h, t, _r, s) => void h.store.trips.reorderStops(t, [s[1]!, s[0]!])],
    ["link changed", (h, _t, r, s) => void h.store.trips.setRemitoStop(r, s[1]!)],
    ["link cleared", (h, _t, r) => void h.store.trips.setRemitoStop(r, null)],
  ];
  for (const [name, mutate] of cases) {
    await withApp(async (h) => {
      const { trip, remito } = await openWith(h);
      const a = h.store.trips.addStop(trip.id, stopIn(1), 10, NOW)!;
      const b = h.store.trips.addStop(trip.id, stopFar(2), 10, NOW)!;
      h.store.trips.setRemitoStop(remito.id, a.id);
      h.positions.window = series(5);
      const gate = deferred();
      h.positions.gate = gate.promise;
      const pending = close(h, trip.id);
      await h.positions.reached(1);
      mutate(h, trip.id, remito.id, [a.id, b.id]);
      gate.resolve();
      const res = await pending;
      assert.equal(res.status, 409, name);
      assert.deepEqual(res.json, { error: "stops_changed" }, name);
      const after = h.store.trips.get(trip.id)!;
      assert.equal(after.closedAt, null, name);
      assert.equal(after.snapshot, null, name);
      h.positions.gate = null;
      assert.equal((await close(h, trip.id)).status, 200, `${name}: retry`);
    });
  }
});

test("a failure computing stops leaves the trip open", async () => {
  await withApp(async (h) => {
    const { trip } = await openWith(h);
    h.store.trips.addStop(trip.id, stopIn(1), 10, NOW);
    h.positions.window = series(5);
    h.positions.error = new Error("boom");
    assert.equal((await close(h, trip.id)).status, 500);
    assert.equal(h.store.trips.get(trip.id)!.closedAt, null);
  });
});

test("while a close is in flight, deleting a remito linked to a stop is 409 close_in_progress; an unlinked one is unaffected", async () => {
  await withApp(async (h) => {
    const { trip, remito } = await openWith(h);
    const free = (await h.call("POST", `${P}/trips/${trip.id}/remitos`, { cookie: w, body: { number: "R-2", customer: "ACME" } })).json;
    const a = h.store.trips.addStop(trip.id, stopIn(1), 10, NOW)!;
    h.store.trips.setRemitoStop(remito.id, a.id);
    h.positions.window = series(5);
    const gate = deferred();
    h.positions.gate = gate.promise;
    const pending = close(h, trip.id);
    await h.positions.reached(1);
    try {
      const refused = await h.call("DELETE", `${P}/remitos/${remito.id}`, { cookie: w });
      assert.equal(refused.status, 409);
      assert.deepEqual(refused.json, { error: "close_in_progress" });
      assert.notEqual(h.store.trips.getRemito(remito.id), null);
      assert.equal((await h.call("DELETE", `${P}/remitos/${free.id}`, { cookie: w })).status, 204);
    } finally {
      gate.resolve();
    }
    assert.equal((await pending).status, 200);
  });
});
