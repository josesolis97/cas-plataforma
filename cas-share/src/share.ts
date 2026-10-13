import { randomBytes } from "node:crypto";
import type { Config } from "./config";
import type { LogFn } from "./log";
import type { TraccarSession } from "./session";
import type { ShareKind, ShareStore } from "./store";
import { ForbiddenError, type TraccarClient } from "./traccar";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/**
 * Known limitation: only shares created through this service are recorded. Links made elsewhere (e.g. geo-web
 * calling Traccar's /api/share/* directly) are unknown to the already_shared/cooldown checks and to the admin
 * list, even though they reuse the same Traccar temporary user.
 */
export const DURATIONS_HOURS = [1, 24, 168] as const;

/**
 * Traccar's cleanup task deletes expired temporary users hourly, so an expired user can linger up to ~60 minutes
 * and would be reused (still expired) by a new share. Re-sharing is refused for this long after expiry.
 */
export const COOLDOWN_MS = 65 * 60_000;

export interface ShareRequest {
  deviceId?: unknown;
  groupId?: unknown;
  durationHours?: unknown;
}

export interface ShareDeps {
  config: Config;
  store: ShareStore;
  traccar: TraccarClient;
  log: LogFn;
  now: () => Date;
}

export interface ShareView {
  id: string;
  kind: ShareKind;
  objectId: number;
  objectName: string;
  url: string;
  expiresAt: string;
  createdAt: string;
}

/** Admin listing: same as ShareView without the link, so the token never leaves the owner's own listing. */
export interface AdminShareView extends Omit<ShareView, "url"> {
  ownerName: string;
  ownerEmail: string;
}

const isId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

export const shareUrl = (config: Config, token: string): string =>
  `${config.publicUrl}/share?token=${encodeURIComponent(token)}`;

/** The email Traccar gives the temporary user it creates for this share. */
export function tempUserEmail(callerEmail: string, kind: ShareKind, objectId: number, uniqueId: string): string {
  return kind === "device" ? `${callerEmail}:${uniqueId}` : `${callerEmail}:group:${objectId}`;
}

export async function createShare(
  deps: ShareDeps,
  caller: TraccarSession,
  cookie: string,
  body: ShareRequest,
): Promise<{ id: string; url: string; expiresAt: string }> {
  const { config, store, traccar, now } = deps;

  const hasDevice = body.deviceId !== undefined;
  const hasGroup = body.groupId !== undefined;
  if (hasDevice === hasGroup) throw new HttpError(400, "exactly one of deviceId or groupId is required");
  const kind: ShareKind = hasDevice ? "device" : "group";
  const objectId = hasDevice ? body.deviceId : body.groupId;
  if (!isId(objectId)) throw new HttpError(400, "invalid id");
  const hours = body.durationHours;
  if (typeof hours !== "number" || !(DURATIONS_HOURS as readonly number[]).includes(hours)) {
    throw new HttpError(400, "durationHours must be 1, 24 or 168");
  }
  if (caller.temporary) throw new HttpError(403, "temporary_user");
  if (store.listActive(caller.id, now().toISOString()).length >= config.maxActivePerUser) {
    throw new HttpError(429, "too_many_active");
  }

  // Authorization uses the caller's own cookie: Traccar only returns what they can see.
  let objectName: string;
  let uniqueId = "";
  if (kind === "device") {
    const device = await traccar.device(cookie, objectId);
    if (!device) throw new HttpError(403, "forbidden");
    objectName = device.name;
    uniqueId = device.uniqueId;
  } else {
    const group = await traccar.group(cookie, objectId);
    if (!group) throw new HttpError(403, "forbidden");
    objectName = group.name;
  }

  let expiration = new Date(now().getTime() + hours * 3_600_000);
  if (caller.expirationTime) {
    const cap = Date.parse(caller.expirationTime);
    if (!Number.isNaN(cap)) {
      if (cap <= now().getTime()) throw new HttpError(403, "forbidden");
      expiration = new Date(Math.min(expiration.getTime(), cap));
    }
  }

  // Traccar reuses the temporary user of an earlier share and never extends its expiration, so a token that
  // outlives the active one would die with that user. Only equal-or-shorter links are allowed meanwhile.
  const activeUntil = store.maxActiveExpiry(caller.id, kind, objectId, now().toISOString());
  if (activeUntil !== null && expiration.getTime() > Date.parse(activeUntil)) {
    throw new HttpError(409, "already_shared", { activeUntil });
  }
  if (activeUntil === null) {
    const nowMs = now().getTime();
    const lastExpiry = store.maxRecentlyExpired(
      caller.id,
      kind,
      objectId,
      new Date(nowMs - COOLDOWN_MS).toISOString(),
      new Date(nowMs).toISOString(),
    );
    if (lastExpiry !== null) {
      throw new HttpError(409, "cooldown", { availableAt: new Date(Date.parse(lastExpiry) + COOLDOWN_MS).toISOString() });
    }
  }

  let token: string;
  try {
    token = await traccar.share(cookie, kind, objectId, expiration.toISOString());
  } catch (err) {
    if (err instanceof ForbiddenError) throw new HttpError(403, "forbidden");
    throw err;
  }

  const id = randomBytes(12).toString("base64url");
  store.insert({
    id,
    userId: caller.id,
    kind,
    objectId,
    objectName,
    uniqueId,
    ownerEmail: caller.email,
    ownerName: caller.name,
    token,
    expiresAt: expiration.toISOString(),
    createdAt: now().toISOString(),
  });
  return { id, url: shareUrl(config, token), expiresAt: expiration.toISOString() };
}
