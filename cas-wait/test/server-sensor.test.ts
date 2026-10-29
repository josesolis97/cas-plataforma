import { test } from "node:test";
import assert from "node:assert/strict";
import { sensorRoutes } from "../src/sensorRoutes";
import type { WaitStore } from "../src/store";
import { COOKIES, NOW, P, fakeUser, withApp, type Harness } from "./server.helpers";

const withRoutes = async (fn: (h: Harness) => Promise<void>) => {
  let real: WaitStore | null = null;
  const lazy = new Proxy({} as WaitStore, { get: (_t, k) => (real as any)[k].bind(real) });
  const user = fakeUser();
  await withApp(
    async (h) => {
      real = h.store;
      await fn({ ...h, user });
    },
    { routes: sensorRoutes(lazy, user), deps: { user } },
  );
};

const put = (h: Harness, id: string | number, body: unknown, cookie: string = COOKIES.a) => h.call("PUT", `${P}/devices/${id}/sensor`, { cookie, body });
const good = { attributeKey: "puertaCarga", mode: "rising", value: true };

test("PUT saves the sensor, records the admin and GET returns it with the value in its original type", async () => {
  await withRoutes(async (h) => {
    const res = await put(h, 1, good);
    assert.deepEqual([res.status, res.json], [200, { deviceId: 1, attributeKey: "puertaCarga", mode: "rising", value: true }]);
    assert.deepEqual(h.store.sensorOf(1), { attributeKey: "puertaCarga", triggerKind: "rising", triggerValue: "true" });
    assert.ok(h.user.calls.some((c) => c.fn === "canSeeDevice" && c.id === 1 && c.fresh));
    const got = await h.call("GET", `${P}/devices/1/sensor`, { cookie: COOKIES.a });
    assert.equal(got.headers.get("cache-control"), "no-store");
    assert.deepEqual(got.json, { sensor: { attributeKey: "puertaCarga", mode: "rising", value: true } });
    await put(h, 1, { attributeKey: "io252", mode: "equals", value: 1 });
    assert.deepEqual((await h.call("GET", `${P}/devices/1/sensor`, { cookie: COOKIES.a })).json, { sensor: { attributeKey: "io252", mode: "equals", value: 1 } });
    await put(h, 1, { attributeKey: "estado", mode: "equals", value: "CARGANDO" });
    assert.deepEqual((await h.call("GET", `${P}/devices/1/sensor`, { cookie: COOKIES.a })).json.sensor.value, "CARGANDO");
  });
});

test("GET without a configured sensor answers sensor null", async () => {
  await withRoutes(async (h) => {
    assert.deepEqual((await h.call("GET", `${P}/devices/1/sensor`, { cookie: COOKIES.a })).json, { sensor: null });
  });
});

test("DELETE clears the sensor, is idempotent and answers 204", async () => {
  await withRoutes(async (h) => {
    await put(h, 1, good);
    const res = await h.call("DELETE", `${P}/devices/1/sensor`, { cookie: COOKIES.a });
    assert.equal(res.status, 204);
    assert.equal(h.store.sensorOf(1), null);
    assert.equal((await h.call("DELETE", `${P}/devices/1/sensor`, { cookie: COOKIES.a })).status, 204);
  });
});

test("only administrators: 403 admin_only on every sensor route, before visibility is looked at", async () => {
  await withRoutes(async (h) => {
    for (const cookie of [COOKIES.w, COOKIES.d]) {
      for (const [m, path, body] of [
        ["GET", "sensor", undefined],
        ["PUT", "sensor", good],
        ["DELETE", "sensor", undefined],
        ["GET", "attributes", undefined],
      ] as const) {
        const res = await h.call(m, `${P}/devices/1/${path}`, { cookie, body });
        assert.deepEqual([m, path, res.status, res.json], [m, path, 403, { error: "admin_only" }]);
        // an invisible device answers the same: a non-admin learns nothing about the target
        assert.equal((await h.call(m, `${P}/devices/3/${path}`, { cookie, body })).status, 403);
      }
    }
    assert.equal(h.store.sensorOf(1), null);
    assert.ok(!h.user.calls.some((c) => c.fn === "canSeeDevice"));
  });
});

test("a readonly administrator may read but not write", async () => {
  await withRoutes(async (h) => {
    assert.deepEqual((await put(h, 1, good, COOKIES.ar)).json, { error: "readonly" });
    assert.equal((await h.call("DELETE", `${P}/devices/1/sensor`, { cookie: COOKIES.ar })).status, 403);
    assert.equal((await h.call("GET", `${P}/devices/1/sensor`, { cookie: COOKIES.ar })).status, 200);
    assert.equal((await h.call("GET", `${P}/devices/1/attributes`, { cookie: COOKIES.ar })).status, 200);
  });
});

test("session and CSRF rules apply: 401 without a session, 403 forbidden_origin, 415 without a JSON body type", async () => {
  await withRoutes(async (h) => {
    assert.equal((await h.call("GET", `${P}/devices/1/sensor`)).status, 401);
    assert.equal((await h.call("PUT", `${P}/devices/1/sensor`, { body: good })).status, 401);
    assert.equal((await h.call("PUT", `${P}/devices/1/sensor`, { cookie: COOKIES.a, body: good, headers: { origin: "https://evil.test" } })).status, 403);
    assert.equal((await h.call("PUT", `${P}/devices/1/sensor`, { cookie: COOKIES.a, body: JSON.stringify(good), json: false })).status, 415);
  });
});

test("an invisible or invalid device is 404 / 400 for an administrator, nothing saved", async () => {
  await withRoutes(async (h) => {
    assert.deepEqual((await put(h, 3, good)).json, { error: "not_found" });
    assert.equal((await put(h, 99, good)).status, 404);
    assert.equal((await h.call("GET", `${P}/devices/3/attributes`, { cookie: COOKIES.a })).status, 404);
    assert.equal((await h.call("GET", `${P}/devices/3/sensor`, { cookie: COOKIES.a })).status, 404);
    assert.equal((await h.call("DELETE", `${P}/devices/3/sensor`, { cookie: COOKIES.a })).status, 404);
    assert.equal((await put(h, "abc", good)).status, 400);
    assert.equal(h.store.sensorOf(3), null);
  });
});

test("validation: field-level 400 and nothing saved", async () => {
  await withRoutes(async (h) => {
    h.store.setSensor({ deviceId: 1, attributeKey: "keep", triggerKind: "equals", triggerValue: "1", userId: 1 }, NOW);
    const bad: [unknown, string, string][] = [
      [{ ...good, attributeKey: "" }, "invalid_attribute_key", "attributeKey"],
      [{ ...good, attributeKey: "   " }, "invalid_attribute_key", "attributeKey"],
      [{ ...good, attributeKey: "a".repeat(65) }, "invalid_attribute_key", "attributeKey"],
      [{ ...good, attributeKey: "1abc" }, "invalid_attribute_key", "attributeKey"],
      [{ ...good, attributeKey: "a b" }, "invalid_attribute_key", "attributeKey"],
      [{ ...good, attributeKey: "a;drop" }, "invalid_attribute_key", "attributeKey"],
      [{ ...good, attributeKey: "__proto__" }, "invalid_attribute_key", "attributeKey"],
      [{ ...good, attributeKey: "constructor" }, "invalid_attribute_key", "attributeKey"],
      [{ ...good, attributeKey: 5 }, "invalid_attribute_key", "attributeKey"],
      [{ mode: "rising", value: true }, "invalid_attribute_key", "attributeKey"],
      [{ ...good, mode: "falling" }, "invalid_mode", "mode"],
      [{ ...good, mode: undefined }, "invalid_mode", "mode"],
      [{ ...good, value: undefined }, "invalid_value", "value"],
      [{ ...good, value: null }, "invalid_value", "value"],
      [{ ...good, value: "" }, "invalid_value", "value"],
      [{ ...good, value: "   " }, "invalid_value", "value"],
      [{ ...good, value: "x".repeat(65) }, "invalid_value", "value"],
      [{ ...good, value: [1] }, "invalid_value", "value"],
      [{ ...good, value: { a: 1 } }, "invalid_value", "value"],
      [{ ...good, value: Number.MAX_VALUE }, "invalid_value", "value"],
    ];
    for (const [body, error, field] of bad) {
      const res = await put(h, 1, body);
      assert.deepEqual([JSON.stringify(body), res.status, res.json], [JSON.stringify(body), 400, { error, field }]);
    }
    assert.equal((await put(h, 1, [good])).json.error, "invalid_body");
    assert.equal((await put(h, 1, { ...good, extra: 1 })).json.error, "invalid_body");
    assert.equal((await put(h, 1, "not json")).json.error, "invalid_body");
    assert.equal((await h.call("PUT", `${P}/devices/1/sensor`, { cookie: COOKIES.a, headers: { "content-type": "application/json" } })).json.error, "invalid_body");
    assert.deepEqual(h.store.sensorOf(1), { attributeKey: "keep", triggerKind: "equals", triggerValue: "1" });
  });
});

test("validation boundaries: a 64 character key and value pass, a 65 character one does not; 0, negatives and false are values", async () => {
  await withRoutes(async (h) => {
    assert.equal((await put(h, 1, { attributeKey: "a".repeat(64), mode: "equals", value: "v".repeat(64) })).status, 200);
    for (const value of [0, -3, 1.5, false]) {
      const res = await put(h, 1, { attributeKey: "k", mode: "equals", value });
      assert.deepEqual([res.status, res.json.value], [200, value]);
    }
  });
});

test("changing the key resets the stored previous value; the same key keeps it", async () => {
  await withRoutes(async (h) => {
    await put(h, 1, good);
    h.store.applyBatch({ devices: [{ positionId: 5, state: { deviceId: 1, fixTime: NOW.getTime(), sensor: { key: "puertaCarga", value: "false" }, inside: [] } }], waits: [] }, NOW);
    await put(h, 1, { ...good, mode: "equals" });
    assert.deepEqual(h.store.loadDevice(1)?.state.sensor, { key: "puertaCarga", value: "false" });
    await put(h, 1, { attributeKey: "enganchado", mode: "rising", value: true });
    assert.equal(h.store.loadDevice(1)?.state.sensor, null);
  });
});

test("DELETE also forgets the stored previous value", async () => {
  await withRoutes(async (h) => {
    await put(h, 1, good);
    h.store.applyBatch({ devices: [{ positionId: 5, state: { deviceId: 1, fixTime: NOW.getTime(), sensor: { key: "puertaCarga", value: "false" }, inside: [] } }], waits: [] }, NOW);
    await h.call("DELETE", `${P}/devices/1/sensor`, { cookie: COOKIES.a });
    assert.equal(h.store.loadDevice(1)?.state.sensor, null);
  });
});

test("a config change never touches an open wait's sensor_at", async () => {
  await withRoutes(async (h) => {
    await put(h, 1, good);
    const [w] = h.store.applyBatch(
      {
        devices: [],
        waits: [
          {
            id: null, deviceId: 1, geofenceId: 10, status: "open", mode: "sensor", startedAt: NOW.getTime() - 60_000, sensorAt: NOW.getTime() - 30_000,
            endedAt: null, endReason: null, thresholdMin: 30, exceededAt: null, exceededNotifiedAt: null, sinOperacion: false, mergeCount: 0,
            lowConfidence: false, lastInsideAt: NOW.getTime() - 30_000,
          },
        ],
      },
      NOW,
    );
    await put(h, 1, { attributeKey: "enganchado", mode: "equals", value: true });
    await h.call("DELETE", `${P}/devices/1/sensor`, { cookie: COOKIES.a });
    const open = h.store.openWaits().find((x) => x.id === w!.id)!;
    assert.equal(open.sensorAt, NOW.getTime() - 30_000);
    assert.equal(open.mode, "sensor");
  });
});

test("GET attributes lists the reported keys with sample values and types, sorted by key", async () => {
  await withRoutes(async (h) => {
    const res = await h.call("GET", `${P}/devices/1/attributes`, { cookie: COOKIES.a });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(res.json, {
      attributes: [
        { key: "driverUniqueId", value: "abc", type: "string" },
        { key: "enganchado", value: false, type: "boolean" },
        { key: "in1", value: 1, type: "number" },
        { key: "io252", value: 0, type: "number" },
        { key: "motion", value: true, type: "boolean" },
        { key: "power", value: 12.6, type: "number" },
        { key: "puertaCarga", value: true, type: "boolean" },
      ],
    });
    // the caller's own cookie is used, never a service token
    assert.ok(h.user.calls.some((c) => c.fn === "latestAttributes" && c.id === 1));
  });
});

test("GET attributes: nothing invented. No position -> empty; nested, null, odd keys and long samples are handled", async () => {
  await withRoutes(async (h) => {
    assert.deepEqual((await h.call("GET", `${P}/devices/2/attributes`, { cookie: COOKIES.a })).json, { attributes: [] });
    h.user.attributes[1] = { ok: "x".repeat(100), nested: { a: 1 }, list: [1], nothing: null, "bad key": 1, "9x": 1, __proto__x: 1, n: Infinity };
    const res = await h.call("GET", `${P}/devices/1/attributes`, { cookie: COOKIES.a });
    assert.deepEqual(res.json, { attributes: [{ key: "__proto__x", value: 1, type: "number" }, { key: "ok", value: "x".repeat(64), type: "string", truncated: true }] });
  });
});

test("GET attributes: at most 200 keys", async () => {
  await withRoutes(async (h) => {
    h.user.attributes[1] = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`k${String(i).padStart(3, "0")}`, i]));
    assert.equal((await h.call("GET", `${P}/devices/1/attributes`, { cookie: COOKIES.a })).json.attributes.length, 200);
  });
});

test("Traccar down is 503 traccar_unavailable on the attributes read", async () => {
  await withRoutes(async (h) => {
    h.user.down = true;
    const res = await h.call("GET", `${P}/devices/1/attributes`, { cookie: COOKIES.a });
    assert.deepEqual([res.status, res.json], [503, { error: "traccar_unavailable" }]);
  });
});

test("GET attributes: numbers beyond the 1e15 a sensor can store (long numeric ids) are left out; the boundary stays", async () => {
  await withRoutes(async (h) => {
    h.user.attributes[1] = { bigId: 8600000010012345, big: 1e15 + 2, edge: 1e15, negEdge: -1e15, negBig: -2e15, small: 3 };
    const res = await h.call("GET", `${P}/devices/1/attributes`, { cookie: COOKIES.a });
    assert.deepEqual(res.json.attributes.map((a: any) => a.key), ["edge", "negEdge", "small"]);
    // everything listed can be saved as a value
    for (const a of res.json.attributes) assert.equal((await put(h, 1, { attributeKey: a.key, mode: "equals", value: a.value })).status, 200);
  });
});

test("GET attributes: a string cut at 64 characters is marked truncated, an exact 64 is not", async () => {
  await withRoutes(async (h) => {
    h.user.attributes[1] = { exact: "e".repeat(64), long: "l".repeat(65), short: "s" };
    const res = await h.call("GET", `${P}/devices/1/attributes`, { cookie: COOKIES.a });
    assert.deepEqual(res.json.attributes, [
      { key: "exact", value: "e".repeat(64), type: "string" },
      { key: "long", value: "l".repeat(64), type: "string", truncated: true },
      { key: "short", value: "s", type: "string" },
    ]);
  });
});
