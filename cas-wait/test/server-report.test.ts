import { test } from "node:test";
import assert from "node:assert/strict";
import type { Wait } from "../src/machine";
import { MAX_REPORT_ROWS, reportRoutes } from "../src/reportRoutes";
import type { WaitStore } from "../src/store";
import { COOKIES, NOW, P, fakeUser, withApp, type Harness } from "./server.helpers";

const MIN = 60_000;
const at = (iso: string): number => Date.parse(iso);

const wait = (over: Partial<Wait> = {}): Wait => ({
  id: null,
  deviceId: 1,
  geofenceId: 10,
  status: "closed",
  mode: "geofence",
  startedAt: at("2026-10-27T13:00:00Z"),
  sensorAt: null,
  endedAt: at("2026-10-27T13:50:00Z"),
  endReason: "exit",
  thresholdMin: 30,
  exceededAt: null,
  exceededNotifiedAt: null,
  sinOperacion: false,
  mergeCount: 0,
  lowConfidence: false,
  lastInsideAt: null,
  ...over,
});

const withReport = async (fn: (h: Harness) => Promise<void>) => {
  let real: WaitStore | null = null;
  const lazy = new Proxy({} as WaitStore, { get: (_t, k) => (real as any)[k].bind(real) });
  const user = fakeUser();
  await withApp(
    async (h) => {
      real = h.store;
      await fn({ ...h, user });
    },
    { routes: reportRoutes(lazy, user, "America/Argentina/Buenos_Aires"), deps: { user } },
  );
};

const seed = (h: Harness, waits: Wait[]) => h.store.applyBatch({ devices: [], waits }, NOW);
const report = (h: Harness, query: string, cookie: string = COOKIES.w) => h.call("GET", `${P}/waits?${query}`, { cookie });
const DAY = "from=2026-10-27&to=2026-10-27";

test("requires a session and is never cached", async () => {
  await withReport(async (h) => {
    assert.equal((await h.call("GET", `${P}/waits?${DAY}`)).status, 401);
    const res = await report(h, DAY);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });
});

test("a closed wait carries the ten columns plus the end reason, in ISO UTC with server-side minutes", async () => {
  await withReport(async (h) => {
    seed(h, [wait({ mode: "sensor", sensorAt: at("2026-10-27T13:25:00Z"), exceededAt: at("2026-10-27T13:30:00Z"), thresholdMin: 20 })]);
    const res = await report(h, DAY);
    assert.equal(res.json.truncated, false);
    assert.equal(res.json.items.length, 1);
    const { id, ...row } = res.json.items[0];
    assert.equal(typeof id, "number");
    assert.deepEqual(row, {
      status: "closed",
      deviceId: 1,
      deviceName: "Alfa",
      geofenceId: 10,
      geofenceName: "Dock",
      startedAt: "2026-10-27T13:00:00.000Z",
      sensorAt: "2026-10-27T13:25:00.000Z",
      endedAt: "2026-10-27T13:50:00.000Z",
      waitMinutes: 25,
      operationMinutes: 25,
      thresholdMin: 20,
      exceeded: true,
      sinOperacion: false,
      lowConfidence: false,
      endReason: "exit",
    });
  });
});

test("a unit without sensor has blank sensor time and operation minutes; the wait is the whole stay", async () => {
  await withReport(async (h) => {
    seed(h, [wait()]);
    const [row] = (await report(h, DAY)).json.items;
    assert.equal(row.sensorAt, null);
    assert.equal(row.operationMinutes, null);
    assert.equal(row.waitMinutes, 50);
  });
});

test("sin_operacion: wait minutes are the full stay, operation is blank and the flag is set", async () => {
  await withReport(async (h) => {
    seed(h, [wait({ mode: "sensor", sinOperacion: true })]);
    const [row] = (await report(h, DAY)).json.items;
    assert.deepEqual([row.waitMinutes, row.operationMinutes, row.sinOperacion], [50, null, true]);
  });
});

test("an open wait has no exit and its minutes run to the server time", async () => {
  await withReport(async (h) => {
    seed(h, [wait({ status: "open", endedAt: null, endReason: null, startedAt: NOW.getTime() - 20 * MIN })]);
    const res = await report(h, "from=2026-10-28&to=2026-10-28");
    const [row] = res.json.items;
    assert.deepEqual([row.status, row.endedAt, row.endReason, row.waitMinutes], ["open", null, null, 20]);
  });
});

test("rows closed by configuration or device removal keep their reason", async () => {
  await withReport(async (h) => {
    seed(h, [
      wait({ endReason: "closed_by_config", startedAt: at("2026-10-27T15:00:00Z"), endedAt: at("2026-10-27T15:10:00Z") }),
      wait({ endReason: "device_removed", startedAt: at("2026-10-27T14:00:00Z"), endedAt: at("2026-10-27T14:10:00Z") }),
    ]);
    const items = (await report(h, DAY)).json.items;
    assert.deepEqual(items.map((i: any) => i.endReason), ["closed_by_config", "device_removed"]);
  });
});

test("the day filter is the Buenos Aires day of the ENTRY (23:30 local is 02:30Z of the next UTC day)", async () => {
  await withReport(async (h) => {
    seed(h, [
      wait({ startedAt: at("2026-10-28T02:30:00Z"), endedAt: at("2026-10-28T03:30:00Z") }), // 27th 23:30 local
      wait({ startedAt: at("2026-10-28T03:00:00Z"), endedAt: at("2026-10-28T03:30:00Z") }), // 28th 00:00 local
    ]);
    const on27 = (await report(h, "from=2026-10-27&to=2026-10-27")).json.items;
    const on28 = (await report(h, "from=2026-10-28&to=2026-10-28")).json.items;
    assert.deepEqual(on27.map((i: any) => i.startedAt), ["2026-10-28T02:30:00.000Z"]);
    assert.deepEqual(on28.map((i: any) => i.startedAt), ["2026-10-28T03:00:00.000Z"]);
    assert.equal((await report(h, "from=2026-10-27&to=2026-10-28")).json.items.length, 2);
  });
});

test("a wait that entered the previous day is not listed even if it ended inside the range", async () => {
  await withReport(async (h) => {
    seed(h, [wait({ startedAt: at("2026-10-27T05:00:00Z"), endedAt: at("2026-10-28T15:00:00Z") })]);
    assert.equal((await report(h, "from=2026-10-28&to=2026-10-28")).json.items.length, 0);
    assert.equal((await report(h, "from=2026-10-27&to=2026-10-27")).json.items.length, 1);
  });
});

test("newest entry first", async () => {
  await withReport(async (h) => {
    seed(h, [
      wait({ startedAt: at("2026-10-27T10:00:00Z"), endedAt: at("2026-10-27T10:30:00Z") }),
      wait({ startedAt: at("2026-10-27T18:00:00Z"), endedAt: at("2026-10-27T18:30:00Z") }),
      wait({ startedAt: at("2026-10-27T14:00:00Z"), endedAt: at("2026-10-27T14:30:00Z") }),
    ]);
    const items = (await report(h, DAY)).json.items;
    assert.deepEqual(items.map((i: any) => i.startedAt.slice(11, 13)), ["18", "14", "10"]);
  });
});

test("date validation: missing, malformed, impossible, reversed and too wide ranges are refused with codes", async () => {
  await withReport(async (h) => {
    const code = async (q: string) => {
      const res = await report(h, q);
      return [res.status, res.json.error];
    };
    assert.deepEqual(await code(""), [400, "invalid_date"]);
    assert.deepEqual(await code("from=2026-10-27"), [400, "invalid_date"]);
    assert.deepEqual(await code("from=27-10-2026&to=2026-10-28"), [400, "invalid_date"]);
    assert.deepEqual(await code("from=2026-02-30&to=2026-03-01"), [400, "invalid_date"]);
    assert.deepEqual(await code("from=2026-10-28&to=2026-10-27"), [400, "invalid_range"]);
    // 92 days inclusive is the widest accepted range
    assert.deepEqual(await code("from=2026-01-01&to=2026-04-02"), [200, undefined]);
    assert.deepEqual(await code("from=2026-01-01&to=2026-04-03"), [400, "range_too_large"]);
  });
});

test("filters: unit and geofence ids accept repeated and comma-separated forms, bad ids are refused", async () => {
  await withReport(async (h) => {
    seed(h, [
      wait({ deviceId: 1, geofenceId: 10 }),
      wait({ deviceId: 2, geofenceId: 10, startedAt: at("2026-10-27T14:00:00Z"), endedAt: at("2026-10-27T14:30:00Z") }),
      wait({ deviceId: 2, geofenceId: 12, startedAt: at("2026-10-27T15:00:00Z"), endedAt: at("2026-10-27T15:30:00Z") }),
    ]);
    const ids = async (q: string) => (await report(h, `${DAY}&${q}`)).json.items.map((i: any) => [i.deviceId, i.geofenceId]);
    assert.deepEqual(await ids("deviceId=1"), [[1, 10]]);
    assert.deepEqual(await ids("deviceId=1&deviceId=2"), [[2, 12], [2, 10], [1, 10]]);
    assert.deepEqual(await ids("deviceId=1,2&geofenceId=12"), [[2, 12]]);
    assert.deepEqual(await ids("geofenceId=10,12"), [[2, 12], [2, 10], [1, 10]]);
    assert.equal((await report(h, `${DAY}&deviceId=abc`)).json.error, "invalid_id");
    assert.equal((await report(h, `${DAY}&geofenceId=1,0`)).json.error, "invalid_id");
  });
});

test("filters: exceeded only, sin_operacion only, and AND when combined", async () => {
  await withReport(async (h) => {
    seed(h, [
      wait({ exceededAt: at("2026-10-27T13:30:00Z"), startedAt: at("2026-10-27T10:00:00Z"), endedAt: at("2026-10-27T11:00:00Z") }),
      wait({ exceededAt: at("2026-10-27T13:30:00Z"), sinOperacion: true, mode: "sensor", startedAt: at("2026-10-27T12:00:00Z"), endedAt: at("2026-10-27T13:00:00Z") }),
      wait({ sinOperacion: true, mode: "sensor", startedAt: at("2026-10-27T14:00:00Z"), endedAt: at("2026-10-27T14:20:00Z") }),
      wait({ startedAt: at("2026-10-27T16:00:00Z"), endedAt: at("2026-10-27T16:20:00Z") }),
    ]);
    const n = async (q: string) => (await report(h, `${DAY}&${q}`)).json.items.length;
    assert.equal(await n(""), 4);
    assert.equal(await n("exceeded=1"), 2);
    assert.equal(await n("sinOperacion=true"), 2);
    assert.equal(await n("exceeded=1&sinOperacion=1"), 1);
    assert.equal(await n("exceeded=0"), 4);
    assert.equal((await report(h, `${DAY}&exceeded=maybe`)).json.error, "invalid_filter");
  });
});

test("visibility: units the caller cannot see are absent, and so are all rows for a caller who sees nothing", async () => {
  await withReport(async (h) => {
    seed(h, [wait({ deviceId: 1 }), wait({ deviceId: 3, startedAt: at("2026-10-27T14:00:00Z"), endedAt: at("2026-10-27T14:30:00Z") })]);
    assert.deepEqual((await report(h, DAY)).json.items.map((i: any) => i.deviceId), [1]);
    assert.deepEqual((await report(h, `${DAY}&deviceId=3`)).json.items, []);
    assert.equal((await report(h, DAY, COOKIES.x)).json.items.length, 0);
  });
});

test("a geofence the caller cannot see keeps the row with the generic name; filtering by it behaves like a missing one", async () => {
  await withReport(async (h) => {
    seed(h, [wait({ geofenceId: 11 })]);
    const [row] = (await report(h, DAY)).json.items;
    assert.deepEqual([row.geofenceId, row.geofenceName], [null, "Geocerca de otro cliente"]);
    assert.deepEqual((await report(h, `${DAY}&geofenceId=11`)).json.items, []);
  });
});

test("visibility is applied before the cap: hidden units do not eat the 5000 rows", async () => {
  await withReport(async (h) => {
    const hidden = Array.from({ length: 30 }, (_, i) => wait({ deviceId: 3, startedAt: at("2026-10-27T20:00:00Z") + i * 1000, endedAt: at("2026-10-27T21:00:00Z") }));
    seed(h, [wait({ startedAt: at("2026-10-27T10:00:00Z"), endedAt: at("2026-10-27T10:30:00Z") }), ...hidden]);
    assert.equal((await report(h, DAY)).json.items.length, 1);
  });
});

test("the cap: exactly 5000 rows is complete, 5001 is cut to the newest 5000 with truncated:true", async () => {
  await withReport(async (h) => {
    const base = at("2026-10-27T03:00:00Z");
    const rows = (n: number) => Array.from({ length: n }, (_, i) => wait({ startedAt: base + i * 1000, endedAt: base + i * 1000 + MIN }));
    seed(h, rows(MAX_REPORT_ROWS));
    const full = (await report(h, DAY)).json;
    assert.equal(full.items.length, MAX_REPORT_ROWS);
    assert.equal(full.truncated, false);
    seed(h, [wait({ startedAt: base + MAX_REPORT_ROWS * 1000, endedAt: base + MAX_REPORT_ROWS * 1000 + MIN })]);
    const cut = (await report(h, DAY)).json;
    assert.equal(cut.items.length, MAX_REPORT_ROWS);
    assert.equal(cut.truncated, true);
    assert.equal(cut.items[0].startedAt, new Date(base + MAX_REPORT_ROWS * 1000).toISOString());
  });
});

test("the threshold column is the snapshot stored on the wait", async () => {
  await withReport(async (h) => {
    seed(h, [wait({ thresholdMin: 45 }), wait({ thresholdMin: 15, startedAt: at("2026-10-27T15:00:00Z"), endedAt: at("2026-10-27T15:10:00Z") })]);
    assert.deepEqual((await report(h, DAY)).json.items.map((i: any) => i.thresholdMin), [15, 45]);
  });
});

test("the upper day boundary is exact to the millisecond: 02:59:59.999Z is still the 27th, 03:00:00.000Z is the 28th", async () => {
  await withReport(async (h) => {
    seed(h, [
      wait({ startedAt: at("2026-10-28T02:59:59.999Z"), endedAt: at("2026-10-28T04:00:00Z") }),
      wait({ startedAt: at("2026-10-28T03:00:00.000Z"), endedAt: at("2026-10-28T04:00:00Z") }),
      wait({ startedAt: at("2026-10-27T02:59:59.999Z"), endedAt: at("2026-10-27T04:00:00Z") }), // the 26th
    ]);
    const on = async (d: string) => (await report(h, `from=${d}&to=${d}`)).json.items.map((i: any) => i.startedAt);
    assert.deepEqual(await on("2026-10-27"), ["2026-10-28T02:59:59.999Z"]);
    assert.deepEqual(await on("2026-10-28"), ["2026-10-28T03:00:00.000Z"]);
    assert.deepEqual(await on("2026-10-26"), ["2026-10-27T02:59:59.999Z"]);
  });
});

test("an empty or blank id filter is refused instead of meaning 'all'", async () => {
  await withReport(async (h) => {
    seed(h, [wait()]);
    for (const q of ["deviceId=", "deviceId=1,", "geofenceId=", "deviceId=,"]) {
      const res = await report(h, `${DAY}&${q}`);
      assert.deepEqual([q, res.status, res.json.error], [q, 400, "invalid_id"]);
    }
    assert.equal((await report(h, `${DAY}&deviceId=1`)).json.items.length, 1);
  });
});

test("duplicated ids do not duplicate rows", async () => {
  await withReport(async (h) => {
    seed(h, [wait()]);
    const items = (await report(h, `${DAY}&deviceId=1&deviceId=1,1&geofenceId=10,10`)).json.items;
    assert.equal(items.length, 1);
  });
});
