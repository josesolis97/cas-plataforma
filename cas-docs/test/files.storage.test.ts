import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { FileStorage, MAX_FILE_BYTES, QUARANTINE_DAYS, UploadError } from "../src/files";

const PDF = Buffer.from("%PDF-1.7\nhello");
const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

function withStorage(fn: (fs: FileStorage, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "cas-docs-files-"));
  const fs = new FileStorage(dir);
  fs.init();
  return fn(fs, dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

const list = (dir: string, sub: string) => readdirSync(join(dir, sub)).sort();

async function rejects(p: Promise<unknown>, status: number, code: string): Promise<void> {
  await assert.rejects(p, (e: unknown) => e instanceof UploadError && e.status === status && e.code === code);
}

test("init creates files/, tmp/ and backup/", () =>
  withStorage(async (_fs, dir) => {
    assert.deepEqual(readdirSync(dir).sort(), ["backup", "files", "tmp"]);
  }));

test("receive stores the bytes under a fresh id and leaves tmp/ empty", () =>
  withStorage(async (fs, dir) => {
    const { id, size } = await fs.receive(Readable.from([PDF]), "application/pdf");
    assert.equal(size, PDF.length);
    assert.deepEqual(list(dir, "files"), [id]);
    assert.deepEqual(readFileSync(join(dir, "files", id)), PDF);
    assert.deepEqual(list(dir, "tmp"), []);
  }));

test("receive sniffs a signature that arrives split over many tiny chunks", () =>
  withStorage(async (fs) => {
    const { size } = await fs.receive(Readable.from([...PDF].map((b) => Buffer.from([b]))), "application/pdf");
    assert.equal(size, PDF.length);
  }));

test("receive refuses content that does not match the declared type (415) and keeps nothing", () =>
  withStorage(async (fs, dir) => {
    await rejects(fs.receive(Readable.from([PDF]), "image/png"), 415, "unsupported_file");
    await rejects(fs.receive(Readable.from([Buffer.from("<html>")]), "application/pdf"), 415, "unsupported_file");
    assert.deepEqual(list(dir, "files"), []);
    assert.deepEqual(list(dir, "tmp"), []);
  }));

test("receive refuses an empty body (400 empty_file)", () =>
  withStorage(async (fs, dir) => {
    await rejects(fs.receive(Readable.from([]), "application/pdf"), 400, "empty_file");
    assert.deepEqual(list(dir, "tmp"), []);
  }));

function bytes(total: number): Readable {
  const chunk = 64 * 1024;
  const head = Buffer.from("%PDF-1.7\n");
  let sent = 0;
  return Readable.from(
    (function* () {
      while (sent < total) {
        const n = Math.min(chunk, total - sent);
        const b = Buffer.alloc(n, 0x20);
        if (sent === 0) head.copy(b);
        sent += n;
        yield b;
      }
    })(),
  );
}

test("the cap is inclusive: exactly 10 MiB is stored, one byte more is 413", () =>
  withStorage(async (fs, dir) => {
    const ok = await fs.receive(bytes(MAX_FILE_BYTES), "application/pdf");
    assert.equal(ok.size, MAX_FILE_BYTES);
    await rejects(fs.receive(bytes(MAX_FILE_BYTES + 1), "application/pdf"), 413, "file_too_large");
    assert.deepEqual(list(dir, "files"), [ok.id]);
    assert.deepEqual(list(dir, "tmp"), []);
  }));

test("a stream that fails midway leaves nothing behind", () =>
  withStorage(async (fs, dir) => {
    const src = new Readable({ read() {} });
    src.push(PDF);
    const p = fs.receive(src, "application/pdf");
    setImmediate(() => src.destroy(new Error("client went away")));
    await assert.rejects(p, /client went away/);
    assert.deepEqual(list(dir, "files"), []);
    assert.deepEqual(list(dir, "tmp"), []);
  }));

test("remove deletes a file, tolerates a missing one and rejects ids that are not UUIDs", () =>
  withStorage(async (fs, dir) => {
    writeFileSync(join(dir, "files", UUID_A), "x");
    await fs.remove(UUID_A);
    await fs.remove(UUID_A);
    assert.deepEqual(list(dir, "files"), []);
    await assert.rejects(fs.remove("../tmp/x"), /invalid file id/);
  }));

const NOW = new Date("2026-10-28T15:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

test("sweep empties tmp/ and QUARANTINES unreferenced files instead of deleting them", () =>
  withStorage(async (fs, dir) => {
    writeFileSync(join(dir, "files", UUID_A), "keep");
    writeFileSync(join(dir, "files", UUID_B), "orphan");
    writeFileSync(join(dir, "tmp", "abc.part"), "partial");
    mkdirSync(join(dir, "tmp", "weird"));
    const res = await fs.sweep(new Set([UUID_A]), NOW);
    assert.deepEqual(res, { refused: false, partials: 2, quarantined: 1, purged: 0 });
    assert.deepEqual(list(dir, "files"), [".quarantine", UUID_A]);
    assert.deepEqual(list(dir, "files/.quarantine"), [UUID_B]);
    assert.equal(readFileSync(join(dir, "files", ".quarantine", UUID_B), "utf8"), "orphan");
    assert.deepEqual(list(dir, "tmp"), []);
  }));

test("a second sweep does not treat the quarantine directory as an orphan", () =>
  withStorage(async (fs, dir) => {
    writeFileSync(join(dir, "files", UUID_A), "keep");
    writeFileSync(join(dir, "files", UUID_B), "orphan");
    await fs.sweep(new Set([UUID_A]), NOW);
    const again = await fs.sweep(new Set([UUID_A]), NOW);
    assert.equal(again.quarantined, 0);
    assert.deepEqual(list(dir, "files/.quarantine"), [UUID_B]);
  }));

test(`quarantined files are purged after ${QUARANTINE_DAYS} days, counted from when they were quarantined`, () =>
  withStorage(async (fs, dir) => {
    mkdirSync(join(dir, "files", ".quarantine"));
    for (const [name, age] of [[UUID_A, 31], [UUID_B, 29]] as const) {
      const path = join(dir, "files", ".quarantine", name);
      writeFileSync(path, "x");
      utimesSync(path, daysAgo(age), daysAgo(age));
    }
    writeFileSync(join(dir, "files", "33333333-3333-4333-8333-333333333333"), "live");
    const res = await fs.sweep(new Set(["33333333-3333-4333-8333-333333333333"]), NOW);
    assert.equal(res.purged, 1);
    assert.deepEqual(list(dir, "files/.quarantine"), [UUID_B]);
  }));

test("a file quarantined by this sweep is not purged by it, whatever its old mtime", () =>
  withStorage(async (fs, dir) => {
    writeFileSync(join(dir, "files", UUID_A), "keep");
    writeFileSync(join(dir, "files", UUID_B), "old orphan");
    utimesSync(join(dir, "files", UUID_B), daysAgo(400), daysAgo(400));
    const res = await fs.sweep(new Set([UUID_A]), NOW);
    assert.equal(res.purged, 0);
    assert.deepEqual(list(dir, "files/.quarantine"), [UUID_B]);
  }));

test("refuses to sweep when the database references no file but files/ is not empty", () =>
  withStorage(async (fs, dir) => {
    writeFileSync(join(dir, "files", UUID_A), "a");
    writeFileSync(join(dir, "tmp", "abc.part"), "partial");
    const res = await fs.sweep(new Set(), NOW);
    assert.equal(res.refused, true);
    assert.deepEqual(list(dir, "files"), [UUID_A]);
    assert.deepEqual(list(dir, "tmp"), ["abc.part"]);
  }));

test("no references and nothing in files/ (only the quarantine) is a normal sweep", () =>
  withStorage(async (fs, dir) => {
    mkdirSync(join(dir, "files", ".quarantine"));
    writeFileSync(join(dir, "tmp", "abc.part"), "partial");
    const res = await fs.sweep(new Set(), NOW);
    assert.equal(res.refused, false);
    assert.equal(res.partials, 1);
  }));

test("the quarantine directory is not reachable through a file id", () =>
  withStorage(async (fs) => {
    await assert.rejects(fs.remove(".quarantine"), /invalid file id/);
    await assert.rejects(fs.openRead(".quarantine/x"), /invalid file id/);
  }));

// --- partial writes (W3) -------------------------------------------------------------------------------------------

import type { FileHandle } from "node:fs/promises";
import { open as realOpen } from "node:fs/promises";

type Wrap = (fh: FileHandle) => FileHandle;
function withFakeHandle(wrap: Wrap, fn: (fs: FileStorage, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "cas-docs-files-"));
  const fs = new FileStorage(dir, { open: async (path, flags, mode) => wrap(await realOpen(path, flags, mode)) });
  fs.init();
  return fn(fs, dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("a handle that writes only a few bytes per call still stores every byte", () =>
  withFakeHandle(
    (fh) =>
      new Proxy(fh, {
        get(target, prop) {
          if (prop === "write")
            return (buf: Buffer, off: number, len: number) => target.write(buf, off, Math.min(3, len));
          const v = Reflect.get(target, prop);
          return typeof v === "function" ? v.bind(target) : v;
        },
      }),
    async (fs, dir) => {
      const body = Buffer.concat([PDF, Buffer.alloc(100, 0x41)]);
      const { id, size } = await fs.receive(Readable.from([body]), "application/pdf");
      assert.equal(size, body.length);
      assert.deepEqual(readFileSync(join(dir, "files", id)), body);
    },
  ));

test("a handle that reports success but wrote nothing fails the upload on the size check and keeps nothing", () =>
  withFakeHandle(
    (fh) =>
      new Proxy(fh, {
        get(target, prop) {
          if (prop === "write") return async (_b: Buffer, _o: number, len: number) => ({ bytesWritten: len });
          const v = Reflect.get(target, prop);
          return typeof v === "function" ? v.bind(target) : v;
        },
      }),
    async (fs, dir) => {
      await assert.rejects(fs.receive(Readable.from([PDF]), "application/pdf"), /size/);
      assert.deepEqual(list(dir, "files"), []);
      assert.deepEqual(list(dir, "tmp"), []);
    },
  ));

test("a handle that makes no progress (0 bytes written) fails instead of looping forever", () =>
  withFakeHandle(
    (fh) =>
      new Proxy(fh, {
        get(target, prop) {
          if (prop === "write") return async () => ({ bytesWritten: 0 });
          const v = Reflect.get(target, prop);
          return typeof v === "function" ? v.bind(target) : v;
        },
      }),
    async (fs, dir) => {
      await assert.rejects(fs.receive(Readable.from([PDF]), "application/pdf"), /no progress/);
      assert.deepEqual(list(dir, "tmp"), []);
    },
  ));

test("freeBytes reports the free space of the data volume", () =>
  withStorage(async (fs) => {
    assert.ok((await fs.freeBytes()) > 0);
  }));
