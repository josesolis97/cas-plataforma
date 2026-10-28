import { test } from "node:test";
import assert from "node:assert/strict";
import { geofenceRoutes } from "../src/geofenceRoutes";
import type { WaitStore } from "../src/store";
import { AREAS, COOKIES, NOW, P, fakeUser, withApp, type Harness } from "./server.helpers";

const withRoutes = async (fn: (h: Harness) => Promise<void>) => {
  // The routes need the store the harness creates, so they are built lazily through a proxy store.
  let real: WaitStore | null = null;
  const lazy = new Proxy({} as WaitStore, { get: (_t, k) => (real as any)[k].bind(real) });
  const user = fakeUser();
  const routes = geofenceRoutes(lazy, user);
  await withApp(async (h) => {
    real = h.store;
    await fn({ ...h, user });
  }, { routes, deps: { user } });
};

const put = (h: Harness, id: string | number, body: unknown, cookie: string = COOKIES.w) => h.call("PUT", `${P}/geofences/${id}`, { cookie, body });

test("GET /geofences lists the caller's visible geofences, missing config meaning not controlled", async () => {
  await withRoutes(async (h) => {
    h.store.setGeofenceConfig({ geofenceId: 10, controlled: true, thresholdMin: 45, userId: 1 }, NOW);
    h.store.setGeofenceConfig({ geofenceId: 11, controlled: true, thresholdMin: 99, userId: 1 }, NOW); // not visible: never listed
    const res = await h.call("GET", `${P}/geofences`, { cookie: COOKIES.w });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(res.json, {
      canEdit: true,
      items: [
        { geofenceId: 10, controlled: true, thresholdMin: 45 },
        { geofenceId: 12, controlled: false, thresholdMin: null },
        { geofenceId: 13, controlled: false, thresholdMin: null },
      ],
    });
  });
});

test("GET /geofences: canEdit follows the session readonly flag only; deviceReadonly still edits", async () => {
  await withRoutes(async (h) => {
    assert.equal((await h.call("GET", `${P}/geofences`, { cookie: COOKIES.r })).json.canEdit, false);
    assert.equal((await h.call("GET", `${P}/geofences`, { cookie: COOKIES.d })).json.canEdit, true);
    assert.equal((await h.call("GET", `${P}/geofences`, { cookie: COOKIES.a })).json.canEdit, true);
    assert.equal((await h.call("GET", `${P}/geofences`, { cookie: COOKIES.ar })).json.canEdit, false);
  });
});

test("GET /geofences: no session is 401 and a user who sees nothing gets an empty list", async () => {
  await withRoutes(async (h) => {
    assert.equal((await h.call("GET", `${P}/geofences`)).status, 401);
    assert.deepEqual((await h.call("GET", `${P}/geofences`, { cookie: COOKIES.x })).json, { canEdit: true, items: [] });
  });
});

test("GET /geofences: Traccar down is 503 traccar_unavailable", async () => {
  await withRoutes(async (h) => {
    h.user.down = true;
    const res = await h.call("GET", `${P}/geofences`, { cookie: COOKIES.w });
    assert.deepEqual([res.status, res.json], [503, { error: "traccar_unavailable" }]);
  });
});

test("PUT saves controlled + threshold for a visible geofence and records who did it", async () => {
  await withRoutes(async (h) => {
    const res = await put(h, 10, { controlled: true, thresholdMin: 45 });
    assert.deepEqual([res.status, res.json], [200, { geofenceId: 10, controlled: true, thresholdMin: 45 }]);
    assert.deepEqual(h.store.controlledGeofences(), [{ geofenceId: 10, thresholdMin: 45, controlledSince: NOW.getTime() }]);
    // the fresh visibility read is used for writes
    assert.ok(h.user.calls.some((c) => c.fn === "canSeeGeofence" && c.fresh));
  });
});

test("PUT accepts the 1 and 1440 boundaries and a deviceReadonly user", async () => {
  await withRoutes(async (h) => {
    assert.equal((await put(h, 10, { controlled: true, thresholdMin: 1 })).status, 200);
    assert.equal((await put(h, 10, { controlled: true, thresholdMin: 1440 })).status, 200);
    assert.equal((await put(h, 10, { controlled: true, thresholdMin: 30 }, COOKIES.d)).status, 200);
  });
});

test("PUT rejects an invalid threshold with a field error and keeps the previous value", async () => {
  await withRoutes(async (h) => {
    await put(h, 10, { controlled: true, thresholdMin: 45 });
    for (const bad of [0, 1441, -5, 1.5, "abc", "30", null, NaN, Infinity]) {
      const res = await put(h, 10, { controlled: true, thresholdMin: bad });
      assert.deepEqual([res.status, res.json], [400, { error: "invalid_threshold", field: "thresholdMin" }], String(bad));
    }
    const missing = await put(h, 10, { controlled: true });
    assert.deepEqual([missing.status, missing.json.error], [400, "invalid_threshold"]);
    assert.equal(h.store.geofenceConfigs().get(10)?.thresholdMin, 45);
  });
});

test("PUT rejects a bad controlled flag or body shape", async () => {
  await withRoutes(async (h) => {
    for (const body of [{ controlled: "yes", thresholdMin: 30 }, { thresholdMin: 30 }, { controlled: 1, thresholdMin: 30 }]) {
      const res = await put(h, 10, body);
      assert.deepEqual([res.status, res.json], [400, { error: "invalid_controlled", field: "controlled" }], JSON.stringify(body));
    }
    for (const body of [[], "x", 5, null, { controlled: true, thresholdMin: 30, extra: 1 }]) {
      const res = await put(h, 10, body);
      assert.deepEqual([res.status, res.json.error], [400, "invalid_body"], JSON.stringify(body));
    }
    const empty = await h.call("PUT", `${P}/geofences/10`, { cookie: COOKIES.w, headers: { "content-type": "application/json" } });
    assert.equal(empty.json.error, "invalid_body");
    assert.deepEqual([...h.store.geofenceConfigs()], []);
  });
});

test("PUT controlled=false needs no threshold, keeps a stored one and still validates a given one", async () => {
  await withRoutes(async (h) => {
    await put(h, 10, { controlled: true, thresholdMin: 45 });
    const off = await put(h, 10, { controlled: false });
    assert.deepEqual([off.status, off.json], [200, { geofenceId: 10, controlled: false, thresholdMin: 45 }]);
    assert.deepEqual(h.store.controlledGeofences(), []);
    assert.equal((await put(h, 10, { controlled: false, thresholdMin: 0 })).json.error, "invalid_threshold");
  });
});

test("PUT switching off a never-configured geofence stores no threshold and GET reports null (nothing invented)", async () => {
  await withRoutes(async (h) => {
    for (const body of [{ controlled: false }, { controlled: false, thresholdMin: null }]) {
      const res = await put(h, 13, body);
      assert.deepEqual([res.status, res.json], [200, { geofenceId: 13, controlled: false, thresholdMin: null }], JSON.stringify(body));
    }
    assert.deepEqual([...h.store.geofenceConfigs()], [[13, { controlled: false, thresholdMin: null }]]);
    const list = await h.call("GET", `${P}/geofences`, { cookie: COOKIES.w });
    assert.deepEqual(list.json.items.find((i: any) => i.geofenceId === 13), { geofenceId: 13, controlled: false, thresholdMin: null });
  });
});

test("PUT controlled=true with thresholdMin null is an invalid threshold", async () => {
  await withRoutes(async (h) => {
    const res = await put(h, 10, { controlled: true, thresholdMin: null });
    assert.deepEqual([res.status, res.json], [400, { error: "invalid_threshold", field: "thresholdMin" }]);
  });
});

test("PUT: a geofence Traccar returned without an area is invalid_area, not an unsupported shape", async () => {
  await withRoutes(async (h) => {
    AREAS[10] = "";
    try {
      const res = await put(h, 10, { controlled: true, thresholdMin: 30 });
      assert.deepEqual([res.status, res.json], [400, { error: "invalid_area" }]);
      assert.equal((await put(h, 10, { controlled: false })).status, 200);
    } finally {
      AREAS[10] = "CIRCLE (-34.6 -58.4, 200)";
    }
  });
});

test("PUT refuses LINESTRING and multi-ring geofences with unsupported_shape, but lets them be switched off", async () => {
  await withRoutes(async (h) => {
    for (const id of [12, 13]) {
      const res = await put(h, id, { controlled: true, thresholdMin: 30 });
      assert.deepEqual([res.status, res.json], [400, { error: "unsupported_shape" }], String(id));
    }
    assert.deepEqual([...h.store.geofenceConfigs()], []);
    assert.equal((await put(h, 12, { controlled: false })).status, 200);
  });
});

test("PUT: readonly session 403 (deviceReadonly does not apply), before anything about the target is revealed", async () => {
  await withRoutes(async (h) => {
    for (const id of [10, 11, 999]) {
      const res = await put(h, id, { controlled: true, thresholdMin: 30 }, COOKIES.r);
      assert.deepEqual([res.status, res.json], [403, { error: "readonly" }], String(id));
    }
    assert.equal((await put(h, 10, { controlled: true, thresholdMin: 30 }, COOKIES.ar)).status, 403);
    assert.deepEqual([...h.store.geofenceConfigs()], []);
  });
});

test("PUT: invisible and nonexistent geofences are the same 404, nothing is saved", async () => {
  await withRoutes(async (h) => {
    const invisible = await put(h, 11, { controlled: true, thresholdMin: 30 });
    const missing = await put(h, 999, { controlled: true, thresholdMin: 30 });
    const blind = await put(h, 10, { controlled: true, thresholdMin: 30 }, COOKIES.x);
    for (const r of [invisible, missing, blind]) assert.deepEqual([r.status, r.json], [404, { error: "not_found" }]);
    assert.deepEqual([...h.store.geofenceConfigs()], []);
  });
});

test("PUT: no session 401, bad id 400, foreign origin 403, wrong content type 415, Traccar down 503", async () => {
  await withRoutes(async (h) => {
    const body = { controlled: true, thresholdMin: 30 };
    assert.equal((await h.call("PUT", `${P}/geofences/10`, { body })).status, 401);
    assert.equal((await put(h, "abc", body)).json.error, "invalid_id");
    assert.equal((await h.call("PUT", `${P}/geofences/10`, { cookie: COOKIES.w, body, headers: { origin: "https://evil.test" } })).status, 403);
    assert.equal((await h.call("PUT", `${P}/geofences/10`, { cookie: COOKIES.w, body: JSON.stringify(body), json: false, headers: { "content-type": "text/plain" } })).status, 415);
    h.user.down = true;
    assert.equal((await put(h, 10, body)).status, 503);
  });
});

test("a threshold-only edit keeps controlledSince", async () => {
  await withRoutes(async (h) => {
    await put(h, 10, { controlled: true, thresholdMin: 30 });
    await put(h, 10, { controlled: true, thresholdMin: 60 });
    assert.equal(h.store.controlledGeofences()[0]!.controlledSince, NOW.getTime());
    assert.equal(h.store.controlledGeofences()[0]!.thresholdMin, 60);
  });
});
