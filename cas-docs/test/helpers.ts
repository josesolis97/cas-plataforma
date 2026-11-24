import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStorage } from "../src/files";
import type { PositionsError, PositionsReader } from "../src/positions";
import { createApp, type AppDeps } from "../src/server";
import type { PositionInput } from "../src/tripsnapshot";
import type { CloseData } from "../src/trips-store";
import { DocsStore } from "../src/store";
import { UpstreamError, type Fresh, type UserSession, type UserTraccar } from "../src/session";

export const PUBLIC_URL = "https://gps.test";
/** 12:00 in Buenos Aires on 2026-10-28; the next local midnight is 2026-10-29T03:00:00.000Z. */
export const NOW = new Date("2026-10-28T15:00:00.000Z");
export const TODAY = "2026-10-28";

const session = (id: number, name: string, flags: Partial<UserSession> = {}): UserSession => ({
  id,
  name,
  administrator: false,
  readonly: false,
  deviceReadonly: false,
  ...flags,
});

export const DEVICES = [
  { id: 1, name: "Alfa" },
  { id: 2, name: "Beta" },
  { id: 3, name: "Gamma" },
];

/** Cookies: `w` writer, `r` readonly, `d` deviceReadonly (all see devices 1 and 2), `x` writer that sees nothing. */
export const COOKIES = { w: "JSESSIONID=w", r: "JSESSIONID=r", d: "JSESSIONID=d", x: "JSESSIONID=x" } as const;

export interface FakeUser extends UserTraccar {
  /** When set, every call fails like an unreachable Traccar. */
  down: boolean;
  /** When set, every call fails with this unexpected error. */
  crash: Error | null;
  calls: { fn: "session" | "canSeeDevice" | "visibleDevices"; deviceId?: number; fresh: boolean }[];
}

export function fakeUser(): FakeUser {
  const sessions: Record<string, UserSession> = {
    [COOKIES.w]: session(10, "Writer"),
    [COOKIES.r]: session(11, "Reader", { readonly: true }),
    [COOKIES.d]: session(12, "DevRO", { deviceReadonly: true }),
    [COOKIES.x]: session(13, "Nobody"),
  };
  const visible: Record<string, { id: number; name: string }[]> = {
    [COOKIES.w]: DEVICES.slice(0, 2),
    [COOKIES.r]: DEVICES.slice(0, 2),
    [COOKIES.d]: DEVICES.slice(0, 2),
    [COOKIES.x]: [],
  };
  const guard = (u: FakeUser) => {
    if (u.crash) throw u.crash;
    if (u.down) throw new UpstreamError("traccar unreachable");
  };
  const user: FakeUser = {
    down: false,
    crash: null,
    calls: [],
    async session(cookie: string | undefined, opts?: Fresh) {
      user.calls.push({ fn: "session", fresh: opts?.fresh === true });
      guard(user);
      return (cookie && sessions[cookie]) || null;
    },
    async canSeeDevice(cookie: string, deviceId: number, opts?: Fresh) {
      user.calls.push({ fn: "canSeeDevice", deviceId, fresh: opts?.fresh === true });
      guard(user);
      return (visible[cookie] ?? []).some((d) => d.id === deviceId);
    },
    async visibleDevices(cookie: string) {
      user.calls.push({ fn: "visibleDevices", fresh: false });
      guard(user);
      return visible[cookie] ?? [];
    },
  };
  return user;
}

export interface FakePositions extends PositionsReader {
  /** Positions handed to `fold` as ONE window. */
  window: PositionInput[];
  /** When set, readTrip rejects with it (after `gate`). */
  error: PositionsError | null;
  /** When set, readTrip waits for it before reading: lets a test interleave two closes. */
  gate: Promise<void> | null;
  calls: { cookie: string; deviceId: number; startedAt: string; endedAt: string }[];
}

export function fakePositions(): FakePositions {
  const reader: FakePositions = {
    window: [],
    error: null,
    gate: null,
    calls: [],
    async readTrip(cookie, deviceId, startedAt, endedAt, initial, fold) {
      reader.calls.push({ cookie, deviceId, startedAt, endedAt });
      if (reader.gate) await reader.gate;
      if (reader.error) throw reader.error;
      return fold(initial, reader.window);
    },
  };
  return reader;
}

export interface Reply {
  status: number;
  headers: Headers;
  json: any;
  bytes: Buffer;
}

export interface Harness {
  store: DocsStore;
  files: FileStorage;
  /** Temp data dir holding files/, tmp/ and backup/ for this app. */
  dataDir: string;
  /** Base URL of the listening app, for requests the `call` helper cannot express (streamed bodies). */
  base: string;
  user: FakeUser;
  positions: FakePositions;
  logs: { level: string; event: string }[];
  /** Raw request against the app; `body` objects are JSON-encoded, strings and Buffers are sent as-is. */
  call(method: string, path: string, opts?: { cookie?: string; body?: unknown; headers?: Record<string, string>; json?: boolean }): Promise<Reply>;
}

export async function withApp(fn: (h: Harness) => Promise<void>, opts: { now?: Date; deps?: Partial<AppDeps> } = {}): Promise<void> {
  const user = fakeUser();
  const positions = fakePositions();
  const logs: Harness["logs"] = [];
  const store = new DocsStore(":memory:", (level, event) => void logs.push({ level, event }));
  const dataDir = mkdtempSync(join(tmpdir(), "cas-docs-test-"));
  const files = new FileStorage(dataDir);
  files.init();
  const app = createApp({
    store,
    files,
    user,
    positions,
    publicUrl: PUBLIC_URL,
    tz: "America/Argentina/Buenos_Aires",
    now: () => opts.now ?? NOW,
    log: (level, event) => void logs.push({ level, event }),
    ...(opts.deps ?? {}),
  });
  await new Promise<void>((r) => app.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  const call: Harness["call"] = async (method, path, o = {}) => {
    const headers: Record<string, string> = { origin: PUBLIC_URL, ...(o.headers ?? {}) };
    if (headers.origin === "") delete headers.origin; // "" in a test means: send no Origin at all
    if (o.cookie) headers.cookie = o.cookie;
    let body: string | Buffer | undefined;
    if (o.body !== undefined) {
      const raw = typeof o.body === "string" || Buffer.isBuffer(o.body);
      body = raw ? (o.body as string | Buffer) : JSON.stringify(o.body);
      if (o.json !== false) headers["content-type"] ??= "application/json";
    }
    const res = await fetch(`${base}${path}`, { method, headers, body: body as BodyInit | undefined });
    const bytes = Buffer.from(await res.arrayBuffer());
    const isJson = (res.headers.get("content-type") ?? "").startsWith("application/json");
    return { status: res.status, headers: res.headers, json: isJson && bytes.length ? JSON.parse(bytes.toString("utf8")) : null, bytes };
  };
  try {
    await fn({ store, files, dataDir, base, user, positions, logs, call });
  } finally {
    await new Promise((r) => app.close(r));
    try {
      store.close();
    } catch {
      /* already closed by a test */
    }
    rmSync(dataDir, { recursive: true, force: true });
  }
}

/** A minimal valid close record for tests that only need a closed trip. */
export const closedData = (over: Partial<CloseData> = {}): CloseData => ({
  closedAt: NOW.toISOString(),
  verdict: "not_applicable",
  distanceM: null,
  coverage: null,
  snapshot: { summaryJson: "{}", lines: [] },
  snapshotVersion: 1,
  ...over,
});
