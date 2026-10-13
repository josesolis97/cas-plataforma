import { test } from "node:test";
import assert from "node:assert/strict";
import { createSessionResolver, UpstreamError } from "../src/session";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

test("forwards the cookie to Traccar and maps the user", async () => {
  let seen: { url: string; cookie: string | null } | null = null;
  const resolve = createSessionResolver((async (url: string, init: RequestInit) => {
    seen = { url, cookie: new Headers(init.headers).get("cookie") };
    return json(200, { id: 7, email: "a@b.c", name: "Ann", administrator: true, temporary: false });
  }) as unknown as typeof fetch, "http://traccar:8082");
  assert.deepEqual(await resolve("JSESSIONID=abc"), { id: 7, email: "a@b.c", name: "Ann", administrator: true, temporary: false });
  assert.deepEqual(seen, { url: "http://traccar:8082/api/session", cookie: "JSESSIONID=abc" });
});

test("no cookie -> null without calling Traccar", async () => {
  const resolve = createSessionResolver((async () => assert.fail("must not fetch")) as unknown as typeof fetch, "http://t");
  assert.equal(await resolve(undefined), null);
});

test("404 and 401 mean no session; other failures are upstream errors", async () => {
  const mk = (res: () => Response | Promise<Response>) => createSessionResolver((async () => res()) as unknown as typeof fetch, "http://t");
  assert.equal(await mk(() => json(404, {}))("c=1"), null);
  assert.equal(await mk(() => json(401, {}))("c=1"), null);
  await assert.rejects(mk(() => json(500, {}))("c=1"), UpstreamError);
  await assert.rejects(mk(() => Promise.reject(new Error("down")))("c=1"), UpstreamError);
});

test("administrator must be strictly true", async () => {
  const resolve = createSessionResolver((async () => json(200, { id: 1, administrator: "yes" })) as unknown as typeof fetch, "http://t");
  assert.equal((await resolve("c=1"))?.administrator, false);
});

test("temporary must be strictly true", async () => {
  const mk = (temporary: unknown) => createSessionResolver((async () => json(200, { id: 1, temporary })) as unknown as typeof fetch, "http://t");
  assert.equal((await mk(true)("c=1"))?.temporary, true);
  assert.equal((await mk("true")("c=1"))?.temporary, false);
});
