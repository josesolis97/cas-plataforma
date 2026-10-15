import { getOnly } from "./traccar";

export interface UserSession {
  id: number;
  name: string;
  administrator: boolean;
  /** Traccar `readonly` user flag. */
  readonly: boolean;
  /** Traccar `deviceReadonly` user flag. */
  deviceReadonly: boolean;
}

/** Thrown when Traccar cannot be reached or answers with something unexpected (not a 401/403/404). */
export class UpstreamError extends Error {}

export interface UserTraccar {
  /** Resolves the caller by forwarding their cookie to GET /api/session; null when there is no valid session. */
  session(cookie: string | undefined): Promise<UserSession | null>;
  /** Whether the user can see the device, asked with the USER's cookie (GET /api/devices?id=). */
  canSeeDevice(cookie: string, deviceId: number): Promise<boolean>;
  /** Ids of every device the user can see (GET /api/devices). */
  visibleDeviceIds(cookie: string): Promise<number[]>;
}

export interface UserTraccarDeps {
  fetch: typeof fetch;
  traccarUrl: string;
  timeoutMs?: number;
}

/**
 * The user's cookie is used ONLY for GET /api/session and GET /api/devices. The wrapped fetch rejects any other
 * method at runtime (see test/nowrites.test.ts for the static side of the guard).
 */
export function createUserTraccar(deps: UserTraccarDeps): UserTraccar {
  const send = getOnly(deps.fetch);
  const timeoutMs = deps.timeoutMs ?? 5000;

  async function get(path: string, cookie: string): Promise<Response> {
    try {
      return await send(`${deps.traccarUrl}${path}`, {
        method: "GET",
        headers: { cookie, accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new UpstreamError("traccar unreachable");
    }
  }

  async function devices(path: string, cookie: string): Promise<number[] | null> {
    const res = await get(path, cookie);
    if (res.status === 401 || res.status === 403 || res.status === 404) return null;
    if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new UpstreamError("traccar returned an unreadable body");
    }
    if (!Array.isArray(body)) throw new UpstreamError("traccar returned an unexpected payload");
    return (body as { id?: unknown }[]).map((d) => d?.id).filter((id): id is number => typeof id === "number");
  }

  return {
    async session(cookie) {
      if (!cookie) return null;
      const res = await get("/api/session", cookie);
      if (res.status === 401 || res.status === 404) return null;
      if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
      const u = (await res.json().catch(() => null)) as Partial<UserSession> | null;
      if (!u || typeof u.id !== "number") return null;
      return {
        id: u.id,
        name: String(u.name ?? ""),
        administrator: u.administrator === true,
        readonly: u.readonly === true,
        deviceReadonly: u.deviceReadonly === true,
      };
    },

    async canSeeDevice(cookie, deviceId) {
      return ((await devices(`/api/devices?id=${deviceId}`, cookie)) ?? []).includes(deviceId);
    },

    async visibleDeviceIds(cookie) {
      return (await devices("/api/devices", cookie)) ?? [];
    },
  };
}
