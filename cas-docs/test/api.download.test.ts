import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { COOKIES, withApp, type Harness } from "./helpers";

const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from("download me")]);
const CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'";

async function docWithFile(h: Harness, name = "Póliza (1).pdf", deviceId = 1): Promise<number> {
  const created = await h.call("POST", `/docs-api/devices/${deviceId}/documents`, { cookie: COOKIES.w, body: { type: "SEGURO" } });
  const id = created.json.id;
  const up = await h.call("PUT", `/docs-api/documents/${id}/file`, {
    cookie: COOKIES.w,
    body: PDF,
    headers: { "content-type": "application/pdf", "x-file-name": encodeURIComponent(name) },
    json: false,
  });
  assert.equal(up.status, 200);
  return id;
}

test("GET serves the stored bytes inline with the hardened headers", () =>
  withApp(async (h) => {
    const id = await docWithFile(h);
    const r = await h.call("GET", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w });
    assert.equal(r.status, 200);
    assert.deepEqual(r.bytes, PDF);
    assert.equal(r.headers.get("content-type"), "application/pdf");
    assert.equal(r.headers.get("content-length"), String(PDF.length));
    assert.equal(r.headers.get("content-disposition"), `inline; filename="P_liza (1).pdf"; filename*=UTF-8''P%C3%B3liza%20%281%29.pdf`);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("cache-control"), "private, no-store");
    assert.equal(r.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(r.headers.get("content-security-policy"), CSP);
    assert.ok(!/sandbox/.test(r.headers.get("content-security-policy")!));
  }));

test("?download=1 switches to attachment", () =>
  withApp(async (h) => {
    const id = await docWithFile(h);
    const r = await h.call("GET", `/docs-api/documents/${id}/file?download=1`, { cookie: COOKIES.w });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-disposition")!, /^attachment; filename=/);
  }));

test("a readonly user can read files", () =>
  withApp(async (h) => {
    const id = await docWithFile(h);
    const r = await h.call("GET", `/docs-api/documents/${id}/file`, { cookie: COOKIES.r });
    assert.equal(r.status, 200);
    assert.deepEqual(r.bytes, PDF);
  }));

test("GET needs a session", () =>
  withApp(async (h) => {
    const id = await docWithFile(h);
    assert.equal((await h.call("GET", `/docs-api/documents/${id}/file`)).status, 401);
    assert.equal((await h.call("GET", `/docs-api/documents/${id}/file`, { cookie: "JSESSIONID=nope" })).status, 401);
  }));

test("404 when the document has no file, does not exist, or is not a valid id", () =>
  withApp(async (h) => {
    const created = await h.call("POST", "/docs-api/devices/1/documents", { cookie: COOKIES.w, body: { type: "VTV" } });
    assert.equal((await h.call("GET", `/docs-api/documents/${created.json.id}/file`, { cookie: COOKIES.w })).status, 404);
    assert.equal((await h.call("GET", "/docs-api/documents/9999/file", { cookie: COOKIES.w })).status, 404);
    assert.equal((await h.call("GET", "/docs-api/documents/abc/file", { cookie: COOKIES.w })).status, 400);
  }));

test("404 for a device the caller cannot see, same answer as a missing document", () =>
  withApp(async (h) => {
    const id = await docWithFile(h);
    const hidden = await h.call("GET", `/docs-api/documents/${id}/file`, { cookie: COOKIES.x });
    const missing = await h.call("GET", "/docs-api/documents/9999/file", { cookie: COOKIES.x });
    assert.equal(hidden.status, 404);
    assert.deepEqual(hidden.json, missing.json);
  }));

test("GET checks session and visibility fresh, never from the cache", () =>
  withApp(async (h) => {
    const id = await docWithFile(h);
    h.user.calls.length = 0;
    await h.call("GET", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w });
    const relevant = h.user.calls.filter((c) => c.fn === "session" || c.fn === "canSeeDevice");
    assert.deepEqual(relevant.map((c) => c.fn), ["session", "canSeeDevice"]);
    assert.ok(relevant.every((c) => c.fresh));
  }));

test("Traccar down is 503 for a download", () =>
  withApp(async (h) => {
    const id = await docWithFile(h);
    h.user.down = true;
    assert.equal((await h.call("GET", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w })).status, 503);
  }));

test("a row whose file vanished from disk is 404 and is logged", () =>
  withApp(async (h) => {
    const id = await docWithFile(h);
    for (const f of readdirSync(join(h.dataDir, "files"))) rmSync(join(h.dataDir, "files", f));
    const r = await h.call("GET", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w });
    assert.equal(r.status, 404);
    assert.ok(h.logs.some((l) => l.event === "docs.file.missing_on_disk"));
  }));

test("a stored image is served with its own type", () =>
  withApp(async (h) => {
    const created = await h.call("POST", "/docs-api/devices/1/documents", { cookie: COOKIES.w, body: { type: "ANMAT" } });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("x")]);
    await h.call("PUT", `/docs-api/documents/${created.json.id}/file`, { cookie: COOKIES.w, body: png, headers: { "content-type": "image/png" }, json: false });
    const r = await h.call("GET", `/docs-api/documents/${created.json.id}/file`, { cookie: COOKIES.w });
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.match(r.headers.get("content-disposition")!, /filename="documento\.png"/);
  }));

test("a file replaced while the download was opening is served from the new id, without an error log", () =>
  withApp(async (h) => {
    const id = await docWithFile(h);
    const real = h.files.openRead.bind(h.files);
    let first = true;
    h.files.openRead = async (fileId: string) => {
      if (first) {
        first = false;
        // A concurrent upload swaps the file and deletes the old one right before this open.
        const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("new")]);
        await h.call("PUT", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w, body: png, headers: { "content-type": "image/png" }, json: false });
        return null;
      }
      return real(fileId);
    };
    const r = await h.call("GET", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.ok(!h.logs.some((l) => l.level === "error"));
  }));

test("a file deleted while the download was opening is a quiet 404", () =>
  withApp(async (h) => {
    const id = await docWithFile(h);
    h.files.openRead = async () => {
      await h.call("DELETE", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w });
      return null;
    };
    const r = await h.call("GET", `/docs-api/documents/${id}/file`, { cookie: COOKIES.w });
    assert.equal(r.status, 404);
    assert.ok(!h.logs.some((l) => l.level === "error"));
  }));
