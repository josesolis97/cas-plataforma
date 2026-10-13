import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/server";
import { loadConfig } from "../src/config";
import { createSessionResolver } from "../src/session";
import { ShareStore } from "../src/store";
import { createTraccarClient } from "../src/traccar";

const NOW = new Date("2026-01-10T12:00:00.000Z");
const H = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

interface Call { method: string; path: string; cookie?: string; body: string }

/** In-memory stand-in for Traccar; records every request so tests can assert what was (not) called. */
function fakeTraccar() {
  const calls: Call[] = [];
  const state = {
    sessions: {
      owner: { id: 2, email: "owner@x.y", name: "Owner", administrator: false, temporary: false, expirationTime: null as string | null },
      other: { id: 3, email: "other@x.y", name: "Other", administrator: false, temporary: false, expirationTime: null as string | null },
      admin: { id: 1, email: "admin@x.y", name: "Admin", administrator: true, temporary: false, expirationTime: null as string | null },
      viewer: { id: 9, email: "owner@x.y:U1", name: "", administrator: false, temporary: true, expirationTime: null as string | null },
    } as Record<string, Record<string, unknown>>,
    devices: { owner: [{ id: 10, name: "Truck", uniqueId: "U1" }], other: [{ id: 11, name: "Van", uniqueId: "U2" }] } as Record<string, unknown[]>,
    groups: { owner: [{ id: 5, name: "Fleet" }], other: [] } as Record<string, unknown[]>,
    users: [] as Record<string, unknown>[],
    shareToken: "SECRET-TOKEN",
  };
  const fetchFn = (async (input: string, init: RequestInit = {}) => {
    const u = new URL(input);
    const h = new Headers(init.headers);
    const cookie = h.get("cookie") ?? undefined;
    const body = init.body ? String(init.body) : "";
    calls.push({ method: init.method ?? "GET", path: u.pathname + u.search, cookie, body });
    const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
    const who = cookie ?? "";
    if (u.pathname === "/api/users") return state.sessions[who]?.administrator ? json(200, state.users) : new Response("", { status: 403 });
    if (u.pathname.startsWith("/api/users/") && init.method === "DELETE") {
      if (!state.sessions[who]?.administrator) return new Response("", { status: 403 });
      const id = Number(u.pathname.split("/").pop());
      state.users = state.users.filter((x) => x.id !== id);
      return new Response(null, { status: 204 });
    }
    if (u.pathname === "/api/session") return state.sessions[who] ? json(200, state.sessions[who]) : new Response("", { status: 404 });
    if (u.pathname === "/api/devices") return json(200, (state.devices[who] ?? []).filter((d) => (d as { id: number }).id === Number(u.searchParams.get("id"))));
    if (u.pathname === "/api/groups") return json(200, state.groups[who] ?? []);
    if (u.pathname.startsWith("/api/share/")) return state.sessions[who]?.temporary ? new Response("", { status: 403 }) : new Response(state.shareToken, { status: 200 });
    return new Response("", { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, state, fetchFn };
}

async function withApp(
  opts: { log?: (...a: unknown[]) => void },
  fn: (base: string, t: ReturnType<typeof fakeTraccar>, store: ShareStore) => Promise<void>,
) {
  const t = fakeTraccar();
  const store = new ShareStore(":memory:");
  const config = loadConfig({ PUBLIC_URL: "https://gps.test" });
  const server = createApp({
    config,
    store,
    traccar: createTraccarClient(t.fetchFn, config.traccarUrl),
    resolveSession: createSessionResolver(t.fetchFn, config.traccarUrl),
    log: (opts.log ?? (() => {})) as never,
    now: () => NOW,
  });
  await new Promise<void>((r) => server.listen(0, r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, t, store);
  } finally {
    server.close();
    store.close();
  }
}

const post = (base: string, cookie: string | undefined, body: unknown) =>
  fetch(base + "/share-api/", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) } });
const shareCalls = (t: ReturnType<typeof fakeTraccar>) => t.calls.filter((c) => c.path.startsWith("/api/share"));

const json = { "content-type": "application/json" };
const del = (base: string, cookie: string, id: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/share-api/${id}`, { method: "DELETE", headers: { cookie, ...json, ...headers } });
const mine = async (base: string, cookie: string) =>
  (await (await fetch(base + "/share-api/mine", { headers: { cookie } })).json()) as { id: string; objectName: string; kind: string }[];
const shareOf = async (base: string, cookie: string, body: unknown) => (await (await post(base, cookie, body)).json()) as { id: string; expiresAt: string };

test("health needs no session; everything else does", async () => {
  await withApp({}, async (base) => {
    assert.equal((await fetch(base + "/share-api/health")).status, 200);
    assert.equal((await post(base, undefined, { deviceId: 10, durationHours: 1 })).status, 401);
    assert.equal((await post(base, "nobody", { deviceId: 10, durationHours: 1 })).status, 401);
    assert.equal((await fetch(base + "/share-api/mine")).status, 401);
    assert.equal((await fetch(base + "/share-api/all")).status, 401);
  });
});

test("owner shares a device with their own cookie; no user lookup or admin call is made", async () => {
  await withApp({}, async (base, t, store) => {
    const res = await post(base, "owner", { deviceId: 10, durationHours: 24 });
    assert.equal(res.status, 201);
    const out = (await res.json()) as { id: string; url: string; expiresAt: string };
    assert.equal(out.url, "https://gps.test/share?token=SECRET-TOKEN");
    assert.equal(out.expiresAt, iso(NOW.getTime() + 24 * H));
    const [call] = shareCalls(t);
    assert.equal(call?.cookie, "owner");
    assert.equal(call?.path, "/api/share/device");
    assert.equal(new URLSearchParams(call?.body).get("expiration"), out.expiresAt);
    const row = store.get(out.id);
    assert.deepEqual([row?.objectName, row?.uniqueId, row?.ownerEmail, row?.ownerName], ["Truck", "U1", "owner@x.y", "Owner"]);
    assert.equal(t.calls.some((c) => c.path.startsWith("/api/users")), false);
  });
});

test("owner shares a group", async () => {
  await withApp({}, async (base, t) => {
    assert.equal((await post(base, "owner", { groupId: 5, durationHours: 1 })).status, 201);
    assert.equal(shareCalls(t)[0]?.path, "/api/share/group");
    assert.deepEqual((await mine(base, "owner")).map((m) => [m.kind, m.objectName]), [["group", "Fleet"]]);
  });
});

test("non-owner device/group -> 403 and no share call", async () => {
  await withApp({}, async (base, t) => {
    assert.equal((await post(base, "other", { deviceId: 10, durationHours: 1 })).status, 403);
    assert.equal((await post(base, "other", { groupId: 5, durationHours: 1 })).status, 403);
    assert.equal(shareCalls(t).length, 0);
  });
});

test("temporary users cannot share", async () => {
  await withApp({}, async (base, t) => {
    t.state.devices["viewer"] = [{ id: 10, name: "Truck", uniqueId: "U1" }];
    assert.equal((await post(base, "viewer", { deviceId: 10, durationHours: 1 })).status, 403);
    assert.equal(shareCalls(t).length, 0);
  });
});

test("validates body: exactly one target, id and duration whitelist", async () => {
  await withApp({}, async (base, t) => {
    for (const body of [
      { durationHours: 1 },
      { deviceId: 10, groupId: 5, durationHours: 1 },
      { deviceId: "10", durationHours: 1 },
      { deviceId: -1, durationHours: 1 },
      { deviceId: 10 },
      { deviceId: 10, durationHours: 2 },
      { deviceId: 10, durationHours: "24" },
      { deviceId: 10, durationHours: 99999 },
    ]) {
      assert.equal((await post(base, "owner", body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await fetch(base + "/share-api/", { method: "POST", body: "{", headers: { cookie: "owner", ...json } })).status, 400);
    assert.equal(t.calls.filter((c) => c.path !== "/api/session").length, 0);
  });
});

test("re-share while active: longer -> 409 already_shared without calling Traccar; equal or shorter is fine", async () => {
  await withApp({}, async (base, t) => {
    const first = await shareOf(base, "owner", { deviceId: 10, durationHours: 24 });
    const before = t.calls.length;
    const res = await post(base, "owner", { deviceId: 10, durationHours: 168 });
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: "already_shared", activeUntil: first.expiresAt });
    assert.equal(t.calls.slice(before).some((c) => c.path.startsWith("/api/share")), false);
    assert.equal((await post(base, "owner", { deviceId: 10, durationHours: 24 })).status, 201); // equal
    assert.equal((await post(base, "owner", { deviceId: 10, durationHours: 1 })).status, 201); // shorter
  });
});

test("re-share is allowed once the previous link expired, and objects are independent", async () => {
  await withApp({}, async (base, _t, store) => {
    store.insert({ id: "old", userId: 2, kind: "device", objectId: 10, objectName: "Truck", uniqueId: "U1", ownerEmail: "owner@x.y", ownerName: "Owner", token: "t", expiresAt: iso(NOW.getTime() - 1), createdAt: iso(NOW.getTime() - 5 * H) });
    assert.equal((await post(base, "owner", { deviceId: 10, durationHours: 168 })).status, 201);
    // the active device share does not constrain the group
    assert.equal((await post(base, "owner", { groupId: 5, durationHours: 168 })).status, 201);
  });
});

test("the cap by the caller's own expiration applies before the already-shared check", async () => {
  await withApp({}, async (base, t) => {
    const cap = iso(NOW.getTime() + 2 * H);
    t.state.sessions["owner"]!.expirationTime = cap;
    const first = await shareOf(base, "owner", { deviceId: 10, durationHours: 168 });
    assert.equal(first.expiresAt, cap);
    assert.equal((await post(base, "owner", { deviceId: 10, durationHours: 24 })).status, 201); // capped to the same instant
  });
});

test("Traccar refusing the share (403) is propagated and nothing is stored", async () => {
  const t = fakeTraccar();
  const wrapped = (async (i: string, init?: RequestInit) =>
    i.includes("/api/share/") ? new Response("", { status: 403 }) : (t.fetchFn as typeof fetch)(i, init)) as unknown as typeof fetch;
  const store = new ShareStore(":memory:");
  const config = loadConfig({});
  const server = createApp({
    config, store, now: () => NOW, log: () => {},
    traccar: createTraccarClient(wrapped, config.traccarUrl),
    resolveSession: createSessionResolver(wrapped, config.traccarUrl),
  });
  await new Promise<void>((r) => server.listen(0, r));
  try {
    const b = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    assert.equal((await post(b, "owner", { deviceId: 10, durationHours: 1 })).status, 403);
    assert.equal(store.listActive(2, NOW.toISOString()).length, 0);
  } finally {
    server.close();
    store.close();
  }
});

test("mine lists only the caller's active shares", async () => {
  await withApp({}, async (base, _t, store) => {
    await post(base, "owner", { deviceId: 10, durationHours: 1 });
    store.insert({ id: "old", userId: 2, kind: "device", objectId: 10, objectName: "Truck", uniqueId: "U1", ownerEmail: "owner@x.y", ownerName: "Owner", token: "t", expiresAt: iso(NOW.getTime() - H), createdAt: iso(NOW.getTime() - 5 * H) });
    store.insert({ id: "theirs", userId: 3, kind: "device", objectId: 11, objectName: "Van", uniqueId: "U2", ownerEmail: "other@x.y", ownerName: "Other", token: "t2", expiresAt: iso(NOW.getTime() + H), createdAt: NOW.toISOString() });
    const list = await mine(base, "owner");
    assert.equal(list.length, 1);
    assert.notEqual(list[0]?.id, "old");
  });
});

test("GET /share-api/all is admin-only and includes the owner", async () => {
  await withApp({}, async (base) => {
    await post(base, "owner", { deviceId: 10, durationHours: 1 });
    await post(base, "other", { deviceId: 11, durationHours: 1 });
    assert.equal((await fetch(base + "/share-api/all", { headers: { cookie: "owner" } })).status, 403);
    const res = await fetch(base + "/share-api/all", { headers: { cookie: "admin" } });
    assert.equal(res.status, 200);
    const all = (await res.json()) as { ownerEmail: string; ownerName: string }[];
    assert.deepEqual(all.map((a) => a.ownerEmail).sort(), ["other@x.y", "owner@x.y"]);
  });
});

test("normal users cannot revoke, not even their own: 403 and no Traccar call", async () => {
  await withApp({}, async (base, t) => {
    const { id } = await shareOf(base, "owner", { deviceId: 10, durationHours: 1 });
    const before = t.calls.length;
    assert.equal((await del(base, "owner", id)).status, 403);
    assert.equal(t.calls.slice(before).filter((c) => c.path !== "/api/session").length, 0);
    assert.equal((await mine(base, "owner")).length, 1);
  });
});

test("admin revoke deletes the temporary user with the admin's own cookie and closes all the owner's links for that object", async () => {
  await withApp({}, async (base, t, store) => {
    const a = await shareOf(base, "owner", { deviceId: 10, durationHours: 24 });
    await shareOf(base, "owner", { deviceId: 10, durationHours: 1 });
    await shareOf(base, "owner", { groupId: 5, durationHours: 1 });
    t.state.users = [
      { id: 50, temporary: true, administrator: false, email: "Owner@x.y:U1" },
      { id: 51, temporary: true, administrator: false, email: "owner@x.y:group:5" },
    ];
    const res = await del(base, "admin", a.id);
    assert.equal(res.status, 204);
    const d = t.calls.find((c) => c.method === "DELETE" && c.path.startsWith("/api/users"));
    assert.equal(d?.path, "/api/users/50");
    assert.equal(d?.cookie, "admin");
    assert.deepEqual(t.state.users.map((u) => u.id), [51]);
    assert.deepEqual((await mine(base, "owner")).map((m) => m.kind), ["group"]);
    assert.notEqual(store.get(a.id)?.revokedAt, null);
  });
});

test("admin revoke when the temporary user is already gone succeeds and closes the rows", async () => {
  await withApp({}, async (base, t) => {
    const { id } = await shareOf(base, "owner", { deviceId: 10, durationHours: 1 });
    t.state.users = [];
    assert.equal((await del(base, "admin", id)).status, 204);
    assert.equal(t.calls.some((c) => c.method === "DELETE" && c.path.startsWith("/api/users")), false);
    assert.equal((await mine(base, "owner")).length, 0);
  });
});

test("a non-temporary or admin user matching the share email is never deleted (409)", async () => {
  await withApp({}, async (base, t, store) => {
    const { id } = await shareOf(base, "owner", { deviceId: 10, durationHours: 1 });
    for (const extra of [{ temporary: false }, { temporary: true, administrator: true }, {}]) {
      t.state.users = [{ id: 70, email: "owner@x.y:U1", ...extra }];
      assert.equal((await del(base, "admin", id)).status, 409);
    }
    assert.equal(t.calls.some((c) => c.method === "DELETE" && c.path.startsWith("/api/users")), false);
    assert.equal(store.get(id)?.revokedAt, null);
  });
});

test("deleteUser itself refuses non-temporary users and mismatched emails", async () => {
  const t = fakeTraccar();
  const client = createTraccarClient(t.fetchFn, "http://t");
  const ok = { id: 1, email: "A@x.y:U1", temporary: true, administrator: false };
  await assert.rejects(client.deleteUser("c", { ...ok, temporary: false }, "a@x.y:U1"));
  await assert.rejects(client.deleteUser("c", { ...ok, administrator: true }, "a@x.y:U1"));
  await assert.rejects(client.deleteUser("c", ok, "b@x.y:U1"));
  assert.equal(t.calls.length, 0);
});

test("unknown share id -> 404 for admins", async () => {
  await withApp({}, async (base) => {
    assert.equal((await del(base, "admin", "nope")).status, 404);
  });
});

test("CSRF: POST and DELETE need JSON content-type (415) and a matching Origin (403)", async () => {
  await withApp({}, async (base, t) => {
    const body = JSON.stringify({ deviceId: 10, durationHours: 1 });
    const send = (method: string, url: string, headers: Record<string, string>, cookie = "owner") =>
      fetch(base + url, { method, body: method === "POST" ? body : undefined, headers: { cookie, ...headers } });
    assert.equal((await send("POST", "/share-api/", {})).status, 415);
    assert.equal((await send("POST", "/share-api/", { "content-type": "text/plain" })).status, 415);
    assert.equal((await send("POST", "/share-api/", { "content-type": "application/x-www-form-urlencoded" })).status, 415);
    assert.equal((await send("DELETE", "/share-api/abc", {}, "admin")).status, 415);
    assert.equal((await send("POST", "/share-api/", { ...json, origin: "https://evil.example" })).status, 403);
    assert.equal((await send("DELETE", "/share-api/abc", { ...json, origin: "null" }, "admin")).status, 403);
    assert.equal(shareCalls(t).length, 0);
    assert.equal((await send("POST", "/share-api/", { ...json, origin: "https://gps.test" })).status, 201);
  });
});

test("per-user throttle: the 11th creation in a minute is 429; another user is unaffected", async () => {
  await withApp({}, async (base) => {
    for (let i = 0; i < 10; i++) assert.equal((await post(base, "owner", { deviceId: 10, durationHours: 1 })).status, 201, `#${i}`);
    assert.equal((await post(base, "owner", { deviceId: 10, durationHours: 1 })).status, 429);
    assert.equal((await post(base, "other", { deviceId: 11, durationHours: 1 })).status, 201);
  });
});

test("tokens and cookies are never logged", async () => {
  const lines: string[] = [];
  await withApp({ log: (...a) => lines.push(JSON.stringify(a)) }, async (base, t) => {
    const { id } = await shareOf(base, "owner", { deviceId: 10, durationHours: 1 });
    await post(base, "owner", { deviceId: 10, durationHours: 24 }); // 409
    t.state.users = [{ id: 50, temporary: true, email: "owner@x.y:U1" }];
    await del(base, "admin", id);
    t.state.users = [{ id: 51, temporary: false, email: "owner@x.y:U1" }];
    await del(base, "admin", id);
  });
  assert.ok(lines.length > 0);
  const all = lines.join("\n");
  for (const secret of ["SECRET-TOKEN", "cookie"]) assert.equal(all.includes(secret), false, secret);
});
