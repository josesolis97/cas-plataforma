// Ralentí (motor encendido sin moverse), calculado a partir de las posiciones de Traccar. Puro: sin red ni base.
//
// No se usa el informe de paradas de Traccar: decide "parado" con el atributo `motion`, que en los Teltonika sale del
// acelerómetro y queda en true mientras el motor vibra, así que un vehículo en ralentí nunca figura detenido.

/** Posición mínima que hace falta para detectar ralentí */
export interface RoutePoint {
  /** Hora del fix, ms */
  t: number;
  /** Velocidad en km/h */
  kmh: number;
  /** Atributo `ignition` del equipo; null cuando la posición no lo trae */
  ignition: boolean | null;
  lat: number;
  lng: number;
}

export interface IdleEpisode {
  startMs: number;
  endMs: number;
  /** Lugar de la primera posición del episodio */
  lat: number;
  lng: number;
}

/** Por debajo de esta velocidad (km/h) con contacto puesto, el vehículo cuenta como detenido con el motor encendido */
export const IDLE_MAX_KMH = 3;
/** Un hueco mayor entre posiciones corta el episodio: no se inventa ralentí donde no hubo datos */
export const IDLE_MAX_GAP_MS = 5 * 60_000;
/** Episodios más cortos no se guardan (un semáforo, una maniobra) */
export const IDLE_MIN_MS = 60_000;

const isIdle = (p: RoutePoint) => p.ignition === true && p.kmh < IDLE_MAX_KMH;

/**
 * Episodios de ralentí: tramos de posiciones con contacto y velocidad menor a IDLE_MAX_KMH, sin huecos de más de
 * IDLE_MAX_GAP_MS. El episodio termina en la primera posición que ya no es ralentí (si llegó a tiempo) o, si no,
 * en la última que lo era. Las posiciones pueden venir desordenadas.
 */
export function detectIdle(points: RoutePoint[], minMs = IDLE_MIN_MS): IdleEpisode[] {
  const sorted = points.filter((p) => Number.isFinite(p.t)).sort((a, b) => a.t - b.t);
  const out: IdleEpisode[] = [];
  let open: IdleEpisode | null = null;
  const close = (endMs: number) => {
    if (open && endMs - open.startMs >= minMs) out.push({ ...open, endMs });
    open = null;
  };
  for (let i = 0; i < sorted.length; i++) {
    const p = sorted[i]!;
    if (open && p.t - open.endMs > IDLE_MAX_GAP_MS) close(open.endMs);
    if (isIdle(p)) {
      if (open) open.endMs = p.t;
      else open = { startMs: p.t, endMs: p.t, lat: p.lat, lng: p.lng };
    } else if (open) {
      close(p.t);
    }
  }
  if (open) close((open as IdleEpisode).endMs);
  return out;
}

export interface GroupInfo {
  id: number;
  parentId: number | null;
  /** Minutos del control de ralentí del grupo (atributo `ralentiMinutos`), o null si no lo tiene */
  idleMinutes: number | null;
}

/** Minutos válidos del atributo del grupo (1 a 120); cualquier otro valor es "desactivado". Igual que el frontend */
export function parseIdleMinutes(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 120 ? n : null;
}

/** Dispositivos cuyo grupo, o algún grupo ancestro, tiene activado el control de ralentí */
export function idleDevices(devices: { id: number; groupId: number | null }[], groups: GroupInfo[]): number[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const on = (groupId: number | null): boolean => {
    const seen = new Set<number>();
    for (let g = groupId === null ? undefined : byId.get(groupId); g && !seen.has(g.id); g = g.parentId === null ? undefined : byId.get(g.parentId)) {
      seen.add(g.id);
      if (g.idleMinutes !== null) return true;
    }
    return false;
  };
  return devices.filter((d) => on(d.groupId)).map((d) => d.id).sort((a, b) => a - b);
}
