import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DocsStore } from "../src/store";

const NOW = new Date("2026-10-28T15:00:00Z");
const FILE = { id: "11111111-1111-4111-8111-111111111111", name: "a.pdf", mime: "application/pdf", size: 9 };

function seeded() {
  const s = new DocsStore(":memory:");
  const doc = s.create({ deviceId: 1, type: "VTV", userId: 9 }, NOW);
  return { s, doc };
}

test("setFile attaches the file and returns the id it replaced", () => {
  const { s, doc } = seeded();
  assert.deepEqual(s.setFile(doc.id, FILE, 9, NOW), { replaced: null });
  assert.deepEqual(s.get(doc.id)!.file, { ...FILE, uploadedAt: NOW.toISOString() });
  const next = { ...FILE, id: "22222222-2222-4222-8222-222222222222", name: "b.png" };
  assert.deepEqual(s.setFile(doc.id, next, 9, NOW), { replaced: FILE.id });
  assert.equal(s.get(doc.id)!.file!.id, next.id);
});

test("setFile on a missing document returns null", () => {
  assert.equal(new DocsStore(":memory:").setFile(99, FILE, 9, NOW), null);
});

test("clearFile detaches the file and returns its id; null when there is none", () => {
  const { s, doc } = seeded();
  assert.equal(s.clearFile(doc.id, 9, NOW), null);
  s.setFile(doc.id, FILE, 9, NOW);
  assert.equal(s.clearFile(doc.id, 9, NOW), FILE.id);
  assert.equal(s.get(doc.id)!.file, null);
});

test("fileIds lists every referenced file", () => {
  const { s, doc } = seeded();
  assert.deepEqual([...s.fileIds()], []);
  s.setFile(doc.id, FILE, 9, NOW);
  assert.deepEqual([...s.fileIds()], [FILE.id]);
});

test("snapshotTo writes a readable copy and refuses to overwrite", () => {
  const dir = mkdtempSync(join(tmpdir(), "cas-docs-snap-"));
  try {
    const { s } = seeded();
    const target = join(dir, "copy.db");
    s.snapshotTo(target);
    assert.equal(readFileSync(target).subarray(0, 15).toString(), "SQLite format 3");
    const copy = new DocsStore(target);
    assert.equal(copy.listByDevice(1).length, 1);
    copy.close();
    assert.throws(() => s.snapshotTo(target));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
