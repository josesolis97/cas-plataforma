import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import { connect } from "node:net";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { COOKIES, PUBLIC_URL, withApp, type Harness } from "./helpers";

const PDF = Buffer.from("%PDF-1.7\nhello");
const list = (h: Harness, sub: string) => readdirSync(join(h.dataDir, sub)).sort();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function newDoc(h: Harness, type = "VTV"): Promise<number> {
  const r = await h.call("POST", "/docs-api/devices/1/documents", { cookie: COOKIES.w, body: { type } });
  return r.json.id;
}

const putHeaders = { origin: PUBLIC_URL, cookie: COOKIES.w, "content-type": "application/pdf" };

/** An upload that sends its first bytes now and finishes when `finish()` is called. */
function slowUpload(h: Harness, id: number): { finish: () => void; done: Promise<number> } {
  const url = new URL(`${h.base}/docs-api/documents/${id}/file`);
  let finish!: () => void;
  const done = new Promise<number>((resolve, reject) => {
    const req = request(url, { method: "PUT", headers: putHeaders }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.write(PDF);
    finish = () => req.end(Buffer.from(" more"));
  });
  return { finish, done };
}

test("uploads over the in-flight cap are refused with 503 busy, and the slot frees when one finishes", () =>
  withApp(
    async (h) => {
      const a = await newDoc(h, "VTV");
      const b = await newDoc(h, "SEGURO");
      const first = slowUpload(h, a);
      await sleep(150);
      const refused = await h.call("PUT", `/docs-api/documents/${b}/file`, { cookie: COOKIES.w, body: PDF, headers: { "content-type": "application/pdf" }, json: false });
      assert.equal(refused.status, 503);
      assert.equal(refused.json.error, "busy");
      first.finish();
      assert.equal(await first.done, 200);
      const ok = await h.call("PUT", `/docs-api/documents/${b}/file`, { cookie: COOKIES.w, body: PDF, headers: { "content-type": "application/pdf" }, json: false });
      assert.equal(ok.status, 200);
      assert.deepEqual(list(h, "tmp"), []);
    },
    { deps: { limits: { maxUploads: 1 } } },
  ));

test("a failed upload also releases its slot", () =>
  withApp(
    async (h) => {
      const id = await newDoc(h);
      for (let i = 0; i < 3; i++) {
        const bad = await h.call("PUT", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w, body: Buffer.from("not a pdf"), headers: { "content-type": "application/pdf" }, json: false });
        assert.equal(bad.status, 415);
      }
      const ok = await h.call("PUT", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w, body: PDF, headers: { "content-type": "application/pdf" }, json: false });
      assert.equal(ok.status, 200);
    },
    { deps: { limits: { maxUploads: 1 } } },
  ));

test("an upload is refused with 507 when the volume has too little free space", () =>
  withApp(
    async (h) => {
      const id = await newDoc(h);
      const r = await h.call("PUT", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w, body: PDF, headers: { "content-type": "application/pdf" }, json: false });
      assert.equal(r.status, 507);
      assert.equal(r.json.error, "insufficient_storage");
      assert.deepEqual(list(h, "files"), []);
      assert.deepEqual(list(h, "tmp"), []);
    },
    { deps: { limits: { minFreeBytes: Number.MAX_SAFE_INTEGER } } },
  ));

test("free space is not an issue by default", () =>
  withApp(async (h) => {
    const id = await newDoc(h);
    const r = await h.call("PUT", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w, body: PDF, headers: { "content-type": "application/pdf" }, json: false });
    assert.equal(r.status, 200);
  }));

test("timeouts: a stalled JSON request is cut at the short limit", () =>
  withApp(
    async (h) => {
      const port = Number(new URL(h.base).port);
      const started = Date.now();
      const closed = await new Promise<number>((resolve) => {
        const sock = connect(port, "127.0.0.1", () => {
          sock.write(
            `POST /docs-api/devices/1/documents HTTP/1.1\r\nHost: x\r\nOrigin: ${PUBLIC_URL}\r\nCookie: ${COOKIES.w}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{`,
          );
        });
        sock.on("close", () => resolve(Date.now() - started));
        sock.on("error", () => {});
      });
      assert.ok(closed < 1500, `closed after ${closed}ms`);
    },
    { deps: { timeouts: { requestMs: 300, uploadMs: 5000 } } },
  ));

test("timeouts: an upload may take longer than the short limit", () =>
  withApp(
    async (h) => {
      const id = await newDoc(h);
      const up = slowUpload(h, id);
      await sleep(700); // well past requestMs
      up.finish();
      assert.equal(await up.done, 200);
    },
    { deps: { timeouts: { requestMs: 300, uploadMs: 5000 } } },
  ));

test("timeouts: a long download is not cut by the short request limit", () =>
  withApp(
    async (h) => {
      const id = await newDoc(h);
      await h.call("PUT", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w, body: PDF, headers: { "content-type": "application/pdf" }, json: false });
      await sleep(500);
      const r = await h.call("GET", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w });
      assert.equal(r.status, 200);
    },
    { deps: { timeouts: { requestMs: 300, uploadMs: 5000 } } },
  ));
