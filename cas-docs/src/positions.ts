import { getOnly } from "./traccar";
import type { PositionInput } from "./tripsnapshot";

export const WINDOW_MS = 6 * 3_600_000;
export const MAX_TRIP_MS = 7 * 24 * 3_600_000;
export const WINDOW_TIMEOUT_MS = 20_000;
export const TOTAL_BUDGET_MS = 90_000;
const DEFAULT_CONCURRENCY = 3;

/** How many 6 h windows a trip interval is read in (at least one, even for a zero-length trip). */
export const windowCount = (fromMs: number, toMs: number): number => Math.max(1, Math.ceil((toMs - fromMs) / WINDOW_MS));

/**
 * unauthorized: Traccar rejected the caller's session (401). not_found: the device is not visible (403/404).
 * unavailable: Traccar failed, timed out or the budget ran out. trip_too_long: the interval exceeds 7 days.
 * aborted: the caller's own signal fired (the client went away); nobody is left to answer.
 */
export type PositionsErrorKind = "unauthorized" | "not_found" | "unavailable" | "trip_too_long" | "aborted";

export class PositionsError extends Error {
  constructor(readonly kind: PositionsErrorKind, message: string) {
    super(message);
  }
}

export interface PositionsDeps {
  fetch: typeof fetch;
  traccarUrl: string;
  /** Clock in ms, replaceable for tests. */
  now?: () => number;
  /** Builds the abort signal for a request limited to `ms`; replaceable for tests. */
  makeSignal?: (ms: number) => AbortSignal;
  /** Windows fetched ahead of the fold. Default 3. */
  concurrency?: number;
}

export interface PositionsReader {
  /**
   * Reads the device's positions in 6 h windows with the CALLER's cookie (GET /api/positions only). Windows may be
   * fetched concurrently but `fold` always receives them in ascending time order and each window is dropped right
   * after it is folded. Any failure rejects with a PositionsError and no partial result is returned. `signal` (optional)
   * cancels the whole read from outside, e.g. when the client disconnects: it rejects with kind "aborted".
   */
  readTrip<T>(
    cookie: string,
    deviceId: number,
    startedAt: string,
    endedAt: string,
    initial: T,
    fold: (acc: T, window: readonly PositionInput[]) => T,
    signal?: AbortSignal,
  ): Promise<T>;
}

export function createPositionsReader(deps: PositionsDeps): PositionsReader {
  const send = getOnly(deps.fetch);
  const now = deps.now ?? Date.now;
  const makeSignal = deps.makeSignal ?? ((ms: number) => AbortSignal.timeout(ms));
  const concurrency = Math.max(1, deps.concurrency ?? DEFAULT_CONCURRENCY);

  return {
    async readTrip(cookie, deviceId, startedAt, endedAt, initial, fold, external) {
      const abortedError = () => new PositionsError("aborted", "read cancelled by the caller");
      if (external?.aborted) throw abortedError();
      if (!Number.isInteger(deviceId) || deviceId <= 0) throw new PositionsError("unavailable", "invalid device id");
      const from = Date.parse(startedAt);
      const to = Date.parse(endedAt);
      if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw new PositionsError("unavailable", "invalid trip interval");
      if (to - from > MAX_TRIP_MS) throw new PositionsError("trip_too_long", "a trip cannot be longer than 7 days");
      const count = windowCount(from, to);
      const deadline = now() + TOTAL_BUDGET_MS;
      const stop = new AbortController();

      const fetchWindow = async (i: number): Promise<PositionInput[]> => {
        const remaining = deadline - now();
        if (remaining <= 0) throw new PositionsError("unavailable", "total time budget exhausted");
        const qs = new URLSearchParams({
          deviceId: String(deviceId),
          from: new Date(from + i * WINDOW_MS).toISOString(),
          to: new Date(Math.min(from + (i + 1) * WINDOW_MS, to)).toISOString(),
        });
        let res: Response;
        let body: unknown;
        try {
          res = await send(`${deps.traccarUrl}/api/positions?${qs}`, {
            method: "GET",
            headers: { cookie, accept: "application/json" },
            redirect: "error",
            signal: AbortSignal.any([stop.signal, makeSignal(Math.min(WINDOW_TIMEOUT_MS, remaining)), ...(external ? [external] : [])]),
          });
          if (res.status === 401) throw new PositionsError("unauthorized", "traccar rejected the session");
          if (res.status === 403 || res.status === 404) throw new PositionsError("not_found", "device not visible");
          if (!res.ok) throw new PositionsError("unavailable", `traccar answered ${res.status}`);
          body = await res.json();
        } catch (e) {
          if (e instanceof PositionsError) throw e;
          if (external?.aborted) throw abortedError();
          throw new PositionsError("unavailable", "traccar unreachable or unreadable");
        }
        if (!Array.isArray(body)) throw new PositionsError("unavailable", "traccar returned an unexpected payload");
        return (body as Partial<PositionInput>[]).filter((p): p is PositionInput => typeof p?.id === "number" && typeof p.fixTime === "string");
      };

      const pending: Promise<PositionInput[]>[] = [];
      try {
        let acc = initial;
        for (let i = 0; i < count; i++) {
          while (pending.length < count && pending.length < i + concurrency) {
            const p = fetchWindow(pending.length);
            p.catch(() => undefined); // surfaced when awaited in order; avoids unhandled rejections for later windows
            pending.push(p);
          }
          const w = await pending[i]!;
          if (external?.aborted) throw abortedError();
          pending[i] = Promise.resolve([]); // drop the window once folded
          acc = fold(acc, w);
        }
        return acc;
      } finally {
        stop.abort();
      }
    },
  };
}
