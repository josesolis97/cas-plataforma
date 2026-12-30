// Pure rules of the DualCam requests: what may be asked, the command it becomes and how the unit's answer is read.
// Command reference: https://wiki.teltonika-gps.com/view/DualCam_SMS_commands

export type Kind = "photo" | "video";
export type Camera = "front" | "rear";

export interface Capabilities {
  photo: Camera[];
  video: Camera[];
}

export interface Order {
  kind: Kind;
  cameras: Camera[];
  /** Video only: start of the footage, unix seconds */
  from: number | null;
  /** Video only: seconds */
  duration: number | null;
}

export type State = "waiting" | "sending" | "done" | "failed";
export type Failure = "busy" | "no_card" | "no_footage" | "ignition_off" | "camera_missing" | "device_error" | "timeout";

export interface Progress {
  state: State;
  failure: Failure | null;
}

export interface UnitEvent {
  type: string;
  time: number;
  attributes: Record<string, unknown>;
}

export const MAX_DURATION_S = 30;
/** The card keeps up to 40 hours of footage */
export const MAX_AGE_S = 40 * 3600;
/** The unit needs the footage already written to the card */
const SETTLE_S = 15;

const CAMERAS: Camera[] = ["front", "rear"];
const isCamera = (v: unknown): v is Camera => CAMERAS.includes(v as Camera);

function cameraList(raw: unknown, fallback: Camera[]): Camera[] {
  if (typeof raw !== "string") return fallback;
  const wanted = raw.split(",").map((s) => s.trim().toLowerCase());
  return CAMERAS.filter((c) => wanted.includes(c));
}

/**
 * What a unit offers: both cameras for photo and video. Video needs a memory card in that camera; without it the unit
 * answers so and the request fails as `no_card`. Traccar device attributes `camera.photo` and `camera.video` override it
 * ("front", "rear", "front,rear" or "none").
 */
export const capabilities = (attributes: Record<string, unknown>): Capabilities => ({
  photo: cameraList(attributes["camera.photo"], ["front", "rear"]),
  video: cameraList(attributes["camera.video"], ["front", "rear"]),
});

/** Validates a browser request; returns an error code instead of throwing. */
export function parseOrder(body: unknown, caps: Capabilities, nowMs: number): Order | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return "invalid_body";
  const b = body as Record<string, unknown>;
  if (b.kind !== "photo" && b.kind !== "video") return "invalid_body";
  const list = b.cameras;
  if (!Array.isArray(list) || list.length === 0 || !list.every(isCamera)) return "invalid_camera";
  const cameras = CAMERAS.filter((c) => list.includes(c));
  if (!cameras.every((c) => caps[b.kind as Kind].includes(c))) return "camera_not_available";
  if (b.kind === "photo") return { kind: "photo", cameras, from: null, duration: null };

  // One video at a time: two of them double an upload that already takes minutes
  if (cameras.length > 1) return "invalid_camera";
  const { from, duration } = b;
  if (!Number.isInteger(duration) || (duration as number) < 1 || (duration as number) > MAX_DURATION_S) return "invalid_duration";
  if (!Number.isSafeInteger(from)) return "invalid_time";
  const now = Math.floor(nowMs / 1000);
  if ((from as number) + (duration as number) + SETTLE_S > now) return "too_recent";
  if ((from as number) < now - MAX_AGE_S) return "too_old";
  return { kind: "video", cameras, from: from as number, duration: duration as number };
}

/** Built only from validated enums and integers: no text of the caller ever reaches the unit. */
export function toCommand(o: Order): string {
  const source = o.cameras.length > 1 ? 3 : o.cameras[0] === "front" ? 1 : 2;
  return o.kind === "photo" ? `camreq:1,${source}` : `camreq:0,${source},${o.from},${o.duration}`;
}

/** Uploads go at about 30-35 kbps, close to a minute per second of video */
export const timeoutMs = (o: Order): number => (o.kind === "photo" ? 6 : 5 + 1.5 * (o.duration ?? 0)) * 60_000;

function readAnswer(text: string): Progress | null {
  const fail = (failure: Failure): Progress => ({ state: "failed", failure });
  if (/already in progress/i.test(text)) return fail("busy");
  if (/TF card|SD card/i.test(text)) return fail("no_card");
  if (/does not exist/i.test(text)) return fail("no_footage");
  if (/ignition/i.test(text)) return fail("ignition_off");
  if (/not present|NAK/i.test(text)) return fail("camera_missing");
  if (/\berror\b/i.test(text)) return fail("device_error");
  if (/preparing to send|ready to send|trying to send|(photo|video) request from source/i.test(text)) return { state: "sending", failure: null };
  return null;
}

/** Another command's answer must not be read as this one's */
const isCameraAnswer = (text: string, kind: Kind): boolean => {
  const about = /(photo|video) request from source/i.exec(text)?.[1]?.toLowerCase();
  return about ? about === kind : /camera|dualcam|TF card|ignition not detected|media request|capture/i.test(text);
};

export function progress(o: Order, sentAtMs: number, events: UnitEvent[], nowMs: number): Progress {
  const since = events.filter((e) => e.time >= sentAtMs).sort((a, b) => a.time - b.time);
  const media = o.kind === "photo" ? "image" : "video";
  const received = since.filter((e) => e.type === "media" && e.attributes.media === media).length;
  if (received >= o.cameras.length) return { state: "done", failure: null };

  const answer = since
    .filter((e) => e.type === "commandResult" && typeof e.attributes.result === "string")
    .map((e) => e.attributes.result as string)
    .find((text) => isCameraAnswer(text, o.kind));
  const read = answer ? readAnswer(answer) : null;
  if (read?.state === "failed") return read;
  if (nowMs - sentAtMs > timeoutMs(o)) return { state: "failed", failure: "timeout" };
  return read ?? { state: "waiting", failure: null };
}
