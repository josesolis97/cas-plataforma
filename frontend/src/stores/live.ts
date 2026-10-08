import { create } from 'zustand'
import type { LiveSocketStatus, LiveUpdate, Position, Unit, UnitEvent } from '@/api'

const MAX_EVENTS = 50

interface LiveState {
  units: Record<number, Unit>
  /** Última posición por unidad */
  positions: Record<number, Position>
  /** Eventos recibidos en vivo, el más reciente primero */
  events: UnitEvent[]
  socket: LiveSocketStatus
  /** Desde cuándo (ms) no hay conexión en tiempo real; null mientras está abierta */
  socketDownSince: number | null
  setInitial: (units: Unit[], positions: Position[]) => void
  apply: (update: LiveUpdate) => void
  setSocket: (status: LiveSocketStatus) => void
  dismissEvent: (id: number) => void
  clearEvents: () => void
  reset: () => void
}

const byId = <T,>(items: T[], key: (item: T) => number) =>
  Object.fromEntries(items.map((i) => [key(i), i])) as Record<number, T>

export const useLive = create<LiveState>()((set) => ({
  units: {},
  positions: {},
  events: [],
  socket: 'closed',
  socketDownSince: null,

  setInitial: (units, positions) =>
    set({ units: byId(units, (u) => u.id), positions: byId(positions, (p) => p.unitId) }),

  apply: ({ units, positions, events }) =>
    set((s) => ({
      units: units?.length ? { ...s.units, ...byId(units, (u) => u.id) } : s.units,
      positions: positions?.length ? mergePositions(s.positions, positions) : s.positions,
      events: events?.length ? [...events.toReversed(), ...s.events].slice(0, MAX_EVENTS) : s.events,
    })),

  setSocket: (socket) =>
    set((s) => ({ socket, socketDownSince: socket === 'open' ? null : (s.socketDownSince ?? Date.now()) })),
  dismissEvent: (id) => set((s) => ({ events: s.events.filter((e) => e.id !== id) })),
  clearEvents: () => set((s) => (s.events.length ? { events: [] } : s)),
  reset: () => set({ units: {}, positions: {}, events: [], socket: 'closed', socketDownSince: null }),
}))

// Ignora posiciones más viejas que la que ya tenemos (llegan datos atrasados de equipos con buffer)
function mergePositions(current: Record<number, Position>, incoming: Position[]) {
  const next = { ...current }
  for (const p of incoming) {
    const prev = next[p.unitId]
    if (!prev || Date.parse(p.time) >= Date.parse(prev.time)) next[p.unitId] = p
  }
  return next
}
