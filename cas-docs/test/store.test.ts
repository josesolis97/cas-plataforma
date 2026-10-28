import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, migrate } from "../src/migrations";
import { DocsStore, DuplicateTypeError, ValidationError } from "../src/store";

const NOW = new Date("2026-10-28T15:00:00Z");
const mk = () => new DocsStore(":memory:");
const base = { deviceId: 1, type: "VTV" as const, userId: 9 };

test("migration v1 creates the documents table and sets user_version", () => {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, MIGRATIONS.length);
  const cols = (db.prepare("PRAGMA table_info(documents)").all() as { name: string; notnull: number }[]);
  assert.equal(cols.find((c) => c.name === "expires_on")!.notnull, 0);
  migrate(db); // idempotent
});

test("migrate refuses a database newer than the build", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA user_version = 99");
  assert.throws(() => migrate(db), /newer/);
});

test("create returns the row; expiry is optional", () => {
  const s = mk();
  const a = s.create({ ...base, expiresOn: "2027-03-01", number: " 123 " }, NOW);
  assert.equal(a.expiresOn, "2027-03-01");
  assert.equal(a.number, "123");
  assert.equal(a.file, null);
  assert.equal(a.createdBy, 9);
  assert.equal(a.createdAt, NOW.toISOString());
  assert.equal(s.create({ ...base, type: "SEGURO" }, NOW).expiresOn, null);
});

test("one document per (device, type): the second is a DuplicateTypeError, another device is fine", () => {
  const s = mk();
  s.create(base, NOW);
  assert.throws(() => s.create(base, NOW), DuplicateTypeError);
  assert.equal(s.create({ ...base, deviceId: 2 }, NOW).deviceId, 2);
  assert.equal(s.listByDevice(1).length, 1);
});

test("invalid dates are rejected, a real leap day is accepted", () => {
  const s = mk();
  for (const bad of ["2027-02-30", "2027-1-1", "tomorrow", "2027-13-01"]) {
    assert.throws(() => s.create({ ...base, expiresOn: bad }, NOW), (e: unknown) => e instanceof ValidationError && e.code === "invalid_date", bad);
  }
  assert.equal(s.create({ ...base, expiresOn: "2028-02-29" }, NOW).expiresOn, "2028-02-29");
});

test("field limits: number 64, issuer 120, notes 500 characters", () => {
  const s = mk();
  const bad = (f: object) => assert.throws(() => s.create({ ...base, type: "ANMAT", ...f }, NOW), (e: unknown) => e instanceof ValidationError && e.code === "invalid_field");
  bad({ number: "x".repeat(65) });
  bad({ issuer: "x".repeat(121) });
  bad({ notes: "x".repeat(501) });
  const ok = s.create({ ...base, type: "ANMAT", number: "x".repeat(64), issuer: "x".repeat(120), notes: "x".repeat(500) }, NOW);
  assert.equal(ok.notes!.length, 500);
});

test("issuer is stored for ANMAT and silently ignored for VTV and SEGURO", () => {
  const s = mk();
  assert.equal(s.create({ ...base, type: "ANMAT", issuer: "ANMAT SA" }, NOW).issuer, "ANMAT SA");
  assert.equal(s.create({ ...base, type: "VTV", issuer: "X" }, NOW).issuer, null);
  const seg = s.create({ ...base, type: "SEGURO" }, NOW);
  assert.equal(s.update(seg.id, { issuer: "X" }, 1, NOW)!.issuer, null);
});

test("update: undefined keeps, null clears, a value replaces; stamps updated_*", () => {
  const s = mk();
  const d = s.create({ ...base, expiresOn: "2027-03-01", number: "A", notes: "n" }, NOW);
  const later = new Date("2026-11-01T00:00:00Z");
  const u = s.update(d.id, { expiresOn: null, number: "B" }, 5, later)!;
  assert.equal(u.expiresOn, null);
  assert.equal(u.number, "B");
  assert.equal(u.notes, "n");
  assert.equal(u.updatedBy, 5);
  assert.equal(u.updatedAt, later.toISOString());
  assert.equal(s.update(d.id, { expiresOn: "2027-04-01" }, 5, later)!.expiresOn, "2027-04-01");
  assert.throws(() => s.update(d.id, { expiresOn: "2027-02-30" }, 5, later), ValidationError);
  assert.equal(s.update(999, { number: "x" }, 1, later), null);
});

test("get and remove; remove returns the deleted row", () => {
  const s = mk();
  const d = s.create(base, NOW);
  assert.equal(s.get(d.id)!.id, d.id);
  assert.equal(s.get(999), null);
  assert.equal(s.remove(d.id)!.id, d.id);
  assert.equal(s.get(d.id), null);
  assert.equal(s.remove(d.id), null);
});

test("listByDevices filters by the visible ids via json_each and handles empty input", () => {
  const s = mk();
  for (const deviceId of [1, 2, 3]) s.create({ ...base, deviceId }, NOW);
  assert.deepEqual(s.listByDevices([1, 3]).map((d) => d.deviceId).sort(), [1, 3]);
  assert.deepEqual(s.listByDevices([]), []);
  assert.deepEqual(s.listByDevices([42]), []);
});

test("non-string values for text fields and expiresOn are ValidationErrors, not TypeErrors", () => {
  const s = mk();
  const code = (c: string) => (e: unknown) => e instanceof ValidationError && e.code === c;
  for (const v of [123, true, {}, [], 1n]) {
    for (const f of ["number", "notes"]) {
      assert.throws(() => s.create({ ...base, [f]: v } as never, NOW), code("invalid_field"), `${f}=${String(v)}`);
    }
    assert.throws(() => s.create({ ...base, type: "ANMAT", issuer: v } as never, NOW), code("invalid_field"));
    assert.throws(() => s.create({ ...base, expiresOn: v } as never, NOW), code("invalid_date"));
  }
  const d = s.create(base, NOW);
  assert.throws(() => s.update(d.id, { number: 5 } as never, 1, NOW), code("invalid_field"));
  assert.throws(() => s.update(d.id, { expiresOn: 5 } as never, 1, NOW), code("invalid_date"));
});
