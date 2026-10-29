import { test } from "node:test";
import assert from "node:assert/strict";
import { createDisabledDetector, type Detector } from "../src/detector";
import { liveRoutes } from "../src/liveRoutes";
import type { Wait } from "../src/machine";
import type { WaitStore } from "../src/store";
import { COOKIES, NOW, P, fakeUser, withApp, type Harness } from "./server.helpers";

const MIN = 60_000;
const N = NOW.getTime();
const ago = (min: number): number => N - min * MIN;

const wait = (over: Partial<Wait> = {}): Wait => ({
  id: null,
  deviceId: 1,
  geofenceId: 10,
  status: "open",
  mode: "geofence",
  startedAt: ago(20),
  sensorAt: null,
  endedAt: null,
  endReason: null,
  thresholdMin: 30,
  exceededAt: null,
  exceededNotifiedAt: null,
  sinOperacion: false,
  mergeCount: 0,
  lowConfidence: false,
  lastInsideAt: ago(1),
  ...over,
});

const enabled = { status: () => ({ enabled: true }) } as unknown as Pick<Detector, "status">;

const withLive = async (fn: (h: Harness) => Promise<void>, detector: Pick<Detector, "status"> = enabled) => {
  let real: WaitStore | null = null;
  const lazy = new Proxy({} as WaitStore, { get: (_t, k) => (real as any)[k].bind(real) });
  const user = fakeUser();
  await withApp(
    async (h) => {
      real = h.store;
      await fn({ ...h, user });
    },
    { routes: liveRoutes(lazy, user, detector), deps: { user } },
  );
};

const seed = (h: Harness, waits: Wait[], cursors: Record<number, number> = {}) =>
  h.store.applyBatch(
    {
      devices: Object.entries(cursors).map(([id, fixTime]) => ({ positionId: 1, state: { deviceId: Number(id), fixTime, sensor: null, inside: [] } })),
      waits,
    },
    NOW,
  );

const live = (h: Harness, cookie: string = COOKIES.w) => h.call("GET", `${P}/waits/live`, { cookie });

test("requires a session: 401 without a cookie, and the answer is never cached", async () => {
  await withLive(async (h) => {
    assert.equal((await h.call("GET", `${P}/waits/live`)).status, 401);
    const res = await live(h);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });
});

test("an empty store answers an empty list, zero counts and the server time", async () => {
  await withLive(async (h) => {
    const res = await live(h);
    assert.deepEqual(res.json, { asOf: NOW.toISOString(), detector: { enabled: true }, counts: { waiting: 0, exceeded: 0 }, items: [] });
  });
});

test("an open wait carries the server-derived fields", async () => {
  await withLive(async (h) => {
    seed(h, [wait({ lowConfidence: true })], { 1: ago(1) });
    const [item] = (await live(h)).json.items;
    assert.equal(typeof item.id, "number");
    assert.deepEqual(
      { ...item, id: undefined },
      {
        id: undefined,
        status: "open",
        deviceId: 1,
        deviceName: "Alfa",
        geofenceId: 10,
        geofenceName: "Dock",
        startedAt: new Date(ago(20)).toISOString(),
        sensorAt: null,
        endedAt: null,
        waitMinutes: 20,
        thresholdMin: 30,
        exceeded: false,
        phase: "waiting",
        noSignal: false,
        lowConfidence: true,
      },
    );
  });
});

test("after the sensor the wait is in operation and its wait minutes stop at the sensor time", async () => {
  await withLive(async (h) => {
    seed(h, [wait({ mode: "sensor", sensorAt: ago(5) })], { 1: ago(1) });
    const [item] = (await live(h)).json.items;
    assert.equal(item.phase, "operation");
    assert.equal(item.waitMinutes, 15);
    assert.equal(item.sensorAt, new Date(ago(5)).toISOString());
  });
});

test("exceeded comes from the stored mark and counts.exceeded only counts open, visible, exceeded waits", async () => {
  await withLive(async (h) => {
    seed(h, [
      wait({ deviceId: 1, startedAt: ago(40), exceededAt: ago(10) }),
      wait({ deviceId: 2, startedAt: ago(10) }),
      // not visible: device 3
      wait({ deviceId: 3, startedAt: ago(50), exceededAt: ago(20) }),
    ]);
    const res = await live(h);
    assert.deepEqual(res.json.counts, { waiting: 2, exceeded: 1 });
    assert.deepEqual(res.json.items.map((i: any) => [i.deviceId, i.exceeded]), [[1, true], [2, false]]);
  });
});

test("waits of units the caller cannot see are neither listed nor counted", async () => {
  await withLive(async (h) => {
    seed(h, [wait({ deviceId: 3, exceededAt: ago(5) }), wait({ deviceId: 2, startedAt: ago(3) })]);
    const res = await live(h);
    assert.deepEqual(res.json.items.map((i: any) => i.deviceId), [2]);
    assert.deepEqual(res.json.counts, { waiting: 1, exceeded: 0 });
    const nobody = await live(h, COOKIES.x);
    assert.deepEqual([nobody.json.items, nobody.json.counts], [[], { waiting: 0, exceeded: 0 }]);
  });
});

test("a geofence the caller cannot see is named 'Geocerca de otro cliente' and its id is not disclosed", async () => {
  await withLive(async (h) => {
    seed(h, [wait({ geofenceId: 11 })]);
    const [item] = (await live(h)).json.items;
    assert.equal(item.geofenceName, "Geocerca de otro cliente");
    assert.equal(item.geofenceId, null);
    assert.equal(item.deviceName, "Alfa");
    assert.ok(!JSON.stringify(item).includes("Yard"));
  });
});

test("counts are computed after filtering: an exceeded wait in a hidden geofence still counts when the unit is visible", async () => {
  await withLive(async (h) => {
    seed(h, [wait({ geofenceId: 11, startedAt: ago(40), exceededAt: ago(10) })]);
    assert.deepEqual((await live(h)).json.counts, { waiting: 1, exceeded: 1 });
  });
});

test("a wait closed by exit within the last 10 minutes is listed as closed and not counted", async () => {
  await withLive(async (h) => {
    seed(h, [
      wait({ deviceId: 1, status: "closed", endReason: "exit", endedAt: ago(3), startedAt: ago(40), exceededAt: ago(10) }),
      wait({ deviceId: 2, startedAt: ago(5) }),
    ]);
    const res = await live(h);
    assert.deepEqual(res.json.counts, { waiting: 1, exceeded: 0 });
    // open first, then recently closed
    assert.deepEqual(res.json.items.map((i: any) => [i.deviceId, i.status]), [[2, "open"], [1, "closed"]]);
    const closed = res.json.items[1];
    assert.equal(closed.endedAt, new Date(ago(3)).toISOString());
    assert.equal(closed.waitMinutes, 37);
    assert.equal(closed.noSignal, false);
  });
});

test("the closed window is inclusive at exactly 10 minutes and ends right after", async () => {
  await withLive(async (h) => {
    seed(h, [
      wait({ deviceId: 1, status: "closed", endReason: "exit", endedAt: ago(10) }),
      wait({ deviceId: 2, status: "closed", endReason: "exit", endedAt: ago(10) - 1 }),
    ]);
    assert.deepEqual((await live(h)).json.items.map((i: any) => i.deviceId), [1]);
  });
});

test("waits closed by configuration or device removal are never listed", async () => {
  await withLive(async (h) => {
    seed(h, [
      wait({ deviceId: 1, status: "closed", endReason: "closed_by_config", endedAt: ago(1) }),
      wait({ deviceId: 2, status: "closed", endReason: "device_removed", endedAt: ago(1) }),
    ]);
    assert.deepEqual((await live(h)).json.items, []);
  });
});

test("open waits are ordered by entry (oldest first) and closed ones by most recent exit", async () => {
  await withLive(async (h) => {
    seed(h, [
      wait({ deviceId: 2, startedAt: ago(5) }),
      wait({ deviceId: 1, geofenceId: 10, startedAt: ago(25) }),
      wait({ deviceId: 1, geofenceId: 12, status: "closed", endReason: "exit", startedAt: ago(30), endedAt: ago(8) }),
      wait({ deviceId: 2, geofenceId: 12, status: "closed", endReason: "exit", startedAt: ago(30), endedAt: ago(2) }),
    ]);
    const items = (await live(h)).json.items;
    assert.deepEqual(items.map((i: any) => [i.deviceId, i.geofenceId, i.status]), [
      [1, 10, "open"],
      [2, 10, "open"],
      [2, 12, "closed"],
      [1, 12, "closed"],
    ]);
  });
});

test("sin senal: an open wait whose last position of any kind is over 2 h old", async () => {
  await withLive(async (h) => {
    seed(
      h,
      [wait({ deviceId: 1 }), wait({ deviceId: 2 })],
      { 1: N - 2 * 60 * MIN - 1, 2: N - 2 * 60 * MIN },
    );
    const items = (await live(h)).json.items;
    assert.deepEqual(items.map((i: any) => [i.deviceId, i.noSignal]), [[1, true], [2, false]]);
  });
});

test("a device without a cursor is not 'sin senal'", async () => {
  await withLive(async (h) => {
    seed(h, [wait({ deviceId: 1 })]);
    assert.equal((await live(h)).json.items[0].noSignal, false);
  });
});

test("the detector flag tells whether detection is on", async () => {
  await withLive(async (h) => {
    assert.deepEqual((await live(h)).json.detector, { enabled: false });
  }, createDisabledDetector("WAIT_TRACCAR_TOKEN is not set"));
});

test("the reason a detector is disabled is never exposed", async () => {
  await withLive(async (h) => {
    assert.ok(!JSON.stringify((await live(h)).json).includes("WAIT_TRACCAR_TOKEN"));
  }, createDisabledDetector("WAIT_TRACCAR_TOKEN is not set"));
});

test("an upstream failure answers 503 traccar_unavailable", async () => {
  await withLive(async (h) => {
    h.user.down = true;
    const res = await live(h);
    assert.deepEqual([res.status, res.json], [503, { error: "traccar_unavailable" }]);
  });
});

test("it only reads: POST is an unknown route", async () => {
  await withLive(async (h) => {
    assert.equal((await h.call("POST", `${P}/waits/live`, { cookie: COOKIES.w, body: {} })).status, 404);
  });
});
