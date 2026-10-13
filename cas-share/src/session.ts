export interface TraccarSession {
  id: number;
  email: string;
  name: string;
  administrator: boolean;
  /** Link-viewer accounts created by Traccar's share feature. */
  temporary: boolean;
  /** ISO string or null when the account never expires. */
  expirationTime: string | null;
}

/** Thrown when Traccar cannot be reached or answers with something unexpected (not a 401/404). */
export class UpstreamError extends Error {}

export type SessionResolver = (cookie: string | undefined) => Promise<TraccarSession | null>;

/** Resolves the caller by forwarding their cookie to Traccar's GET /api/session. */
export function createSessionResolver(fetchFn: typeof fetch, traccarUrl: string): SessionResolver {
  return async (cookie) => {
    if (!cookie) return null;
    let res: Response;
    try {
      res = await fetchFn(`${traccarUrl}/api/session`, {
        headers: { cookie, accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw new UpstreamError("traccar unreachable");
    }
    if (res.status === 401 || res.status === 404) return null;
    if (!res.ok) throw new UpstreamError(`traccar answered ${res.status}`);
    const u = (await res.json()) as Partial<TraccarSession> | null;
    if (!u || typeof u.id !== "number") return null;
    return {
      id: u.id,
      email: String(u.email ?? ""),
      name: String(u.name ?? ""),
      administrator: u.administrator === true,
      temporary: u.temporary === true,
      expirationTime: typeof u.expirationTime === "string" ? u.expirationTime : null,
    };
  };
}
