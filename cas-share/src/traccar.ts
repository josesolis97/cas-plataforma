import { UpstreamError } from "./session";

/** Minimal shape of Traccar objects we rely on; everything else is passed through untouched. */
export interface TraccarDevice {
  id: number;
  name: string;
  uniqueId: string;
}
export interface TraccarGroup {
  id: number;
  name: string;
}
export interface TraccarUser {
  id: number;
  email: string;
  expirationTime?: string | null;
  temporary?: boolean;
  administrator?: boolean;
  [key: string]: unknown;
}

export class ForbiddenError extends Error {}

export interface TraccarClient {
  /** Devices visible to the caller matching `id`. Uses the caller's cookie. */
  device(cookie: string, id: number): Promise<TraccarDevice | null>;
  /** Groups visible to the caller. Uses the caller's cookie. */
  group(cookie: string, id: number): Promise<TraccarGroup | null>;
  /** Traccar's share endpoints, as the caller. Returns the plain-text token. */
  share(cookie: string, kind: "device" | "group", id: number, expiration: string): Promise<string>;
  /** Revokes a token with the caller's cookie. Resolves to whether Traccar accepted it. */
  revoke(cookie: string, token: string): Promise<boolean>;
  /** Looks a user up by exact (case-insensitive) email. Uses the caller's cookie, so it only works for administrators. */
  findUserByEmail(cookie: string, email: string): Promise<TraccarUser | null>;
  /** Deletes a user with the caller's cookie, but only a temporary non-admin whose email equals `expectedEmail`. */
  deleteUser(cookie: string, user: TraccarUser, expectedEmail: string): Promise<void>;
}

/**
 * Traccar < 6.18 answers POST /api/share/* with the bare token as text; 6.18+ answers JSON
 * `{ "token": "...", "expiration": "..." }`. Accept both so the sidecar survives either server.
 */
export function parseShareToken(body: string): string {
  const text = body.trim();
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as { token?: unknown };
      return typeof parsed.token === "string" ? parsed.token.trim() : "";
    } catch {
      return "";
    }
  }
  return text;
}

export function createTraccarClient(fetchFn: typeof fetch, baseUrl: string): TraccarClient {
  async function call(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetchFn(`${baseUrl}${url}`, { ...init, signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new UpstreamError("traccar unreachable");
    }
  }
  const asCaller = (cookie: string): Record<string, string> => ({ cookie, accept: "application/json" });

  return {
    async device(cookie, id) {
      const res = await call(`/api/devices?id=${id}`, { headers: asCaller(cookie) });
      if (res.status === 401 || res.status === 403 || res.status === 404) return null;
      if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
      const list = (await res.json()) as Partial<TraccarDevice>[];
      const d = Array.isArray(list) ? list.find((x) => x.id === id) : undefined;
      return d && typeof d.uniqueId === "string" ? { id, name: String(d.name ?? ""), uniqueId: d.uniqueId } : null;
    },

    async group(cookie, id) {
      const res = await call("/api/groups", { headers: asCaller(cookie) });
      if (res.status === 401 || res.status === 403) return null;
      if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
      const list = (await res.json()) as Partial<TraccarGroup>[];
      const g = Array.isArray(list) ? list.find((x) => x.id === id) : undefined;
      return g ? { id, name: String(g.name ?? "") } : null;
    },

    async share(cookie, kind, id, expiration) {
      const body = new URLSearchParams({ [kind === "device" ? "deviceId" : "groupId"]: String(id), expiration });
      const res = await call(`/api/share/${kind}`, {
        method: "POST",
        headers: { ...asCaller(cookie), "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      if (res.status === 403) throw new ForbiddenError("sharing not permitted");
      if (!res.ok) throw new UpstreamError(`traccar share answered ${res.status}`);
      const token = parseShareToken(await res.text());
      if (!token) throw new UpstreamError("traccar returned an empty token");
      return token;
    },

    async revoke(cookie, token) {
      const res = await call("/api/session/token/revoke", {
        method: "POST",
        headers: { ...asCaller(cookie), "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }),
      });
      return res.ok;
    },

    async findUserByEmail(cookie, email) {
      const res = await call("/api/users", { headers: asCaller(cookie) });
      if (res.status === 401 || res.status === 403) throw new ForbiddenError("not allowed to list users");
      if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
      const users = (await res.json()) as TraccarUser[];
      const wanted = email.toLowerCase();
      return (Array.isArray(users) ? users : []).find((u) => String(u.email ?? "").toLowerCase() === wanted) ?? null;
    },

    async deleteUser(cookie, user, expectedEmail) {
      if (user.temporary !== true || user.administrator === true || String(user.email ?? "").toLowerCase() !== expectedEmail.toLowerCase()) {
        throw new ForbiddenError("refusing to delete a user that is not the expected temporary share user");
      }
      const res = await call(`/api/users/${user.id}`, { method: "DELETE", headers: asCaller(cookie) });
      if (res.status === 401 || res.status === 403) throw new ForbiddenError("not allowed to delete users");
      if (res.status === 404) return; // already gone
      if (!res.ok) throw new UpstreamError(`traccar user delete answered ${res.status}`);
    },
  };
}
