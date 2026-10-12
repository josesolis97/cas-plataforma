import { digitsOnly } from "./phone";

export interface TraccarAccess {
  url: string;
  user: string;
  password: string;
}

interface TraccarUser { id: number; phone?: string | null }
interface TraccarNotification { attributes?: Record<string, unknown> | null }

/** Users (by phone digits) that own at least one notification with channel "whatsapp". */
export function computeOptedInPhones(
  users: TraccarUser[],
  notificationsByUser: Map<number, TraccarNotification[]>,
): Set<string> {
  const phones = new Set<string>();
  for (const user of users) {
    const phone = digitsOnly(user.phone ?? "");
    if (!phone) continue;
    const list = notificationsByUser.get(user.id) ?? [];
    if (list.some((n) => n.attributes?.channel === "whatsapp")) phones.add(phone);
  }
  return phones;
}

export async function loadOptedInPhones(access: TraccarAccess, fetchFn: typeof fetch): Promise<Set<string>> {
  const base = access.url.replace(/\/+$/, "");
  const headers = {
    authorization: "Basic " + Buffer.from(`${access.user}:${access.password}`).toString("base64"),
    accept: "application/json",
  };
  const getJson = async <T>(path: string): Promise<T> => {
    const res = await fetchFn(base + path, { headers, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Traccar ${path} answered ${res.status}`);
    return (await res.json()) as T;
  };

  const users = await getJson<TraccarUser[]>("/api/users");
  const withPhone = users.filter((u) => digitsOnly(u.phone ?? "") !== "");
  const notificationsByUser = new Map<number, TraccarNotification[]>();
  await Promise.all(
    withPhone.map(async (u) => {
      notificationsByUser.set(u.id, await getJson<TraccarNotification[]>(`/api/notifications?userId=${u.id}`));
    }),
  );
  return computeOptedInPhones(withPhone, notificationsByUser);
}

export interface OptInLookup {
  isEnabled(phone: string): Promise<boolean>;
}

/** Lazy TTL cache of the opted-in phone set. Loader failures propagate to the caller. */
export class OptInCache implements OptInLookup {
  private phones: Set<string> | null = null;
  private loadedAt = 0;
  private inflight: Promise<Set<string>> | null = null;

  constructor(
    private readonly loader: () => Promise<Set<string>>,
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  async isEnabled(phone: string): Promise<boolean> {
    const set = await this.get();
    return set.has(digitsOnly(phone));
  }

  ageSeconds(): number | null {
    return this.phones ? Math.floor((this.now() - this.loadedAt) / 1000) : null;
  }

  private async get(): Promise<Set<string>> {
    if (this.phones && this.now() - this.loadedAt < this.ttlMs) return this.phones;
    this.inflight ??= this.loader()
      .then((set) => {
        this.phones = set;
        this.loadedAt = this.now();
        return set;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }
}
