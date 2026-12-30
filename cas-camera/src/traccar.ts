import type { UnitEvent } from "./camera";

/** Traccar cannot be reached or answered something unexpected. */
export class UpstreamError extends Error {}

export interface UserSession {
  id: number;
  name: string;
  /** Link-viewer accounts created by Traccar's share feature */
  temporary: boolean;
}

/** Calls made with the USER's cookie: who is asking and whether they can see the unit. Never writes. */
export interface UserTraccar {
  session(cookie: string | undefined): Promise<UserSession | null>;
  canSeeDevice(cookie: string, deviceId: number): Promise<boolean>;
}

/** Calls made with the technical token. */
export interface UnitGateway {
  /** Attributes of the unit, or null when it is not linked to the technical user (= it has no camera). */
  attributes(deviceId: number): Promise<Record<string, unknown> | null>;
  /** Sends the command right away; `offline` when the unit is not connected. */
  send(deviceId: number, command: string): Promise<"sent" | "offline">;
  events(deviceId: number, from: Date, to: Date): Promise<UnitEvent[]>;
}

const DENIED = new Set([400, 401, 403, 404]);

function caller(fetchFn: typeof fetch, base: string, timeoutMs: number) {
  return async (path: string, init: RequestInit): Promise<Response> => {
    try {
      return await fetchFn(base + path, { redirect: "error", signal: AbortSignal.timeout(timeoutMs), ...init });
    } catch {
      throw new UpstreamError("traccar unreachable");
    }
  };
}

async function json(res: Response): Promise<unknown> {
  if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
  try {
    return await res.json();
  } catch {
    throw new UpstreamError("traccar returned an unreadable body");
  }
}

const findDevice = (body: unknown, id: number): Record<string, unknown> | null =>
  (Array.isArray(body) ? (body as Record<string, unknown>[]).find((d) => d?.id === id) : undefined) ?? null;

export function createUserTraccar(fetchFn: typeof fetch, base: string): UserTraccar {
  const call = caller(fetchFn, base, 5000);
  const get = (path: string, cookie: string) => call(path, { headers: { cookie, accept: "application/json" } });
  return {
    async session(cookie) {
      if (!cookie) return null;
      const res = await get("/api/session", cookie);
      if (DENIED.has(res.status)) return null;
      const u = (await json(res)) as Record<string, unknown> | null;
      if (!u || typeof u.id !== "number") return null;
      return { id: u.id, name: String(u.name ?? ""), temporary: u.temporary === true };
    },
    async canSeeDevice(cookie, id) {
      const res = await get(`/api/devices?id=${id}`, cookie);
      if (DENIED.has(res.status)) return false;
      return findDevice(await json(res), id) !== null;
    },
  };
}

export function createUnitGateway(fetchFn: typeof fetch, base: string, token: string): UnitGateway {
  const call = caller(fetchFn, base, 15_000);
  const headers = { authorization: `Bearer ${token}`, accept: "application/json" };
  return {
    async attributes(id) {
      const res = await call(`/api/devices?id=${id}`, { headers });
      // 400 = SecurityException: the unit is not linked to the technical user. A 401 is a bad token, not "no camera".
      if (res.status === 400 || res.status === 404) return null;
      const device = findDevice(await json(res), id);
      return device ? ((device.attributes ?? {}) as Record<string, unknown>) : null;
    },
    async send(id, command) {
      const res = await call("/api/commands/send", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        // noQueue: a request must not fire hours later, when the unit reconnects
        body: JSON.stringify({ deviceId: id, type: "custom", attributes: { data: command, noQueue: true } }),
      });
      if (res.status === 400) {
        const text = await res.text().catch(() => "");
        // What Traccar 6 answers to a noQueue command when the unit has no live connection
        if (/Failed to send command/i.test(text)) return "offline";
        throw new UpstreamError(`traccar refused the command: ${text.split("\n")[0]?.slice(0, 160)}`);
      }
      if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
      return "sent";
    },
    async events(id, from, to) {
      const q = new URLSearchParams({ deviceId: String(id), from: from.toISOString(), to: to.toISOString() });
      q.append("type", "media");
      q.append("type", "commandResult");
      const body = await json(await call(`/api/reports/events?${q}`, { headers }));
      if (!Array.isArray(body)) throw new UpstreamError("traccar returned an unexpected payload");
      return (body as Record<string, unknown>[]).map((e) => ({
        type: String(e.type),
        time: Date.parse(String(e.eventTime)),
        attributes: (e.attributes ?? {}) as Record<string, unknown>,
      }));
    },
  };
}
