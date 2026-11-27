import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { FileStorage } from "../src/files";
import { MIGRATIONS, migrate } from "../src/migrations";
import { DocsStore } from "../src/store";

const NOW = new Date("2026-10-28T15:00:00Z");
const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

const version = (db: DatabaseSync) => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
const tables = (db: DatabaseSync) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
const rawDb = (s: DocsStore) => (s as unknown as { db: DatabaseSync }).db;

test("a v1 database with documents migrates to v2 and keeps its rows", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(MIGRATIONS[0]!);
  db.exec("PRAGMA user_version = 1");
  db.prepare("INSERT INTO documents(device_id, type, created_at) VALUES (7, 'VTV', ?)").run(NOW.toISOString());

  migrate(db);

  assert.equal(MIGRATIONS.length, 5);
  assert.equal(version(db), 5);
  assert.deepEqual(tables(db), ["documents", "remito_files", "remito_lines", "remito_stops", "remitos", "trip_alert_outbox", "trip_alert_state", "trip_stop_alert_state", "trip_stop_outbox", "trip_stops", "trips"]);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM documents WHERE device_id = 7").get() as { n: number }).n, 1);
});

test("re-applying step 2 over its own tables is idempotent (rollback via user_version = 1)", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  db.prepare("INSERT INTO trips(device_id, started_at, created_at) VALUES (1, ?, ?)").run(NOW.toISOString(), NOW.toISOString());
  db.exec("PRAGMA user_version = 1");

  migrate(db);

  assert.equal(version(db), 5);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM trips").get() as { n: number }).n, 1);
});

test("schema: one open trip per device, a closed one frees the slot", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const ins = db.prepare("INSERT INTO trips(device_id, started_at, created_at, closed_at) VALUES (?, ?, ?, ?)");
  const t = NOW.toISOString();
  ins.run(1, t, t, null);
  assert.throws(() => ins.run(1, t, t, null), /UNIQUE/);
  ins.run(2, t, t, null);
  ins.run(1, t, t, t);
  ins.run(1, t, t, t);
});

test("schema: trip verdict and line range CHECK constraints", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  const t = NOW.toISOString();
  assert.throws(() => db.prepare("INSERT INTO trips(device_id, started_at, created_at, verdict) VALUES (1, ?, ?, 'bogus')").run(t, t), /CHECK/);
  db.prepare("INSERT INTO trips(device_id, started_at, created_at) VALUES (1, ?, ?)").run(t, t);
  db.prepare("INSERT INTO remitos(trip_id, number, customer, created_at) VALUES (1, 'R1', 'ACME', ?)").run(t);
  const line = db.prepare("INSERT INTO remito_lines(remito_id, position, product, quantity, temp_min, temp_max) VALUES (1, ?, 'p', ?, ?, ?)");
  line.run(0, 1, 2, 8);
  line.run(1, 1, null, null);
  assert.throws(() => line.run(2, 1, 2, null), /CHECK/);
  assert.throws(() => line.run(3, 1, null, 8), /CHECK/);
  assert.throws(() => line.run(4, 1, 8, 2), /CHECK/);
  assert.throws(() => line.run(5, 0, null, null), /CHECK/);
});

test("DocsStore enables foreign_keys: a remito for a missing trip is rejected", () => {
  const s = new DocsStore(":memory:");
  assert.equal((rawDb(s).prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys, 1);
  assert.throws(
    () => rawDb(s).prepare("INSERT INTO remitos(trip_id, number, customer, created_at) VALUES (99, 'R', 'C', ?)").run(NOW.toISOString()),
    /FOREIGN KEY/,
  );
});

function seedRemitoFile(s: DocsStore, fileId: string): void {
  const db = rawDb(s);
  const t = NOW.toISOString();
  db.prepare("INSERT INTO trips(device_id, started_at, created_at) VALUES (1, ?, ?)").run(t, t);
  db.prepare("INSERT INTO remitos(trip_id, number, customer, created_at) VALUES (1, 'R1', 'ACME', ?)").run(t);
  db.prepare("INSERT INTO remito_files(remito_id, file_id, name, mime, size, uploaded_at) VALUES (1, ?, 'p.jpg', 'image/jpeg', 3, ?)").run(fileId, t);
}

test("fileIds unions document files and remito files", () => {
  const s = new DocsStore(":memory:");
  const doc = s.create({ deviceId: 1, type: "VTV", userId: 9 }, NOW);
  s.setFile(doc.id, { id: UUID_A, name: "a.pdf", mime: "application/pdf", size: 9 }, 9, NOW);
  assert.deepEqual([...s.fileIds()], [UUID_A]);
  seedRemitoFile(s, UUID_B);
  assert.deepEqual([...s.fileIds()].sort(), [UUID_A, UUID_B]);
});

test("startup sweep keeps remito proofs even when no document references a file (no quarantine, no refusal)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cas-docs-trips-"));
  try {
    const fs = new FileStorage(dir);
    fs.init();
    writeFileSync(join(dir, "files", UUID_B), "proof");
    const s = new DocsStore(":memory:");
    seedRemitoFile(s, UUID_B);

    const res = await fs.sweep(s.fileIds(), NOW);

    assert.deepEqual(res, { refused: false, partials: 0, quarantined: 0, purged: 0 });
    assert.deepEqual(readdirSync(join(dir, "files")).sort(), [".quarantine", UUID_B]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("startup sweep still quarantines a file nothing references, and refuses when no row references any file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cas-docs-trips-"));
  try {
    const fs = new FileStorage(dir);
    fs.init();
    writeFileSync(join(dir, "files", UUID_A), "orphan");
    writeFileSync(join(dir, "files", UUID_B), "proof");
    const s = new DocsStore(":memory:");
    assert.equal((await fs.sweep(s.fileIds(), NOW)).refused, true);

    seedRemitoFile(s, UUID_B);
    const res = await fs.sweep(s.fileIds(), NOW);
    assert.deepEqual(res, { refused: false, partials: 0, quarantined: 1, purged: 0 });
    assert.deepEqual(readdirSync(join(dir, "files", ".quarantine")), [UUID_A]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
