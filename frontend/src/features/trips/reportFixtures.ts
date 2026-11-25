import type { Remito, Trip } from './service'
import type { StopSnapshot } from './snapshot'

// Realistic closed-trip fixtures shared by the report tests (view model and rendering).

export const NOW = '2026-03-02T12:00:00.000Z'

const stop = (over: Partial<StopSnapshot>): StopSnapshot => ({
  stopId: 1, position: 0, geofenceId: 5, name: 'Depósito Central', status: 'visited',
  firstArrival: '2026-03-01T10:00:00.000Z', lastDeparture: '2026-03-01T10:40:00.000Z', visitCount: 2, totalDwellMinutes: 40,
  arrivalClipped: false, departureClipped: false, outOfSequence: false, visits: [],
  temp: { segments: 3, min: 2, max: 9, avg: 5.5, gapMinutes: 0 }, linkedRemitoIds: [7], ...over,
})

export const remito = (over: Partial<Remito> = {}): Remito => ({
  id: 7, tripId: 1, number: 'R-0007', customer: 'Frigorífico Sur', destination: 'Av. Siempre Viva 742', notes: null,
  lines: [
    { id: 70, position: 0, product: 'Helado 1 L', quantity: 120, unit: 'cajas', lot: 'L-2201', tempMin: -25, tempMax: -18, coldChain: true },
    { id: 71, position: 1, product: 'Pallets vacíos', quantity: 4, unit: null, lot: null, tempMin: null, tempMax: null, coldChain: false },
  ],
  files: [
    { id: 'f1', name: 'remito-firmado.pdf', mime: 'application/pdf', size: 1000, uploadedAt: '2026-03-01T11:00:00.000Z' },
    { id: 'f2', name: 'foto-entrega.jpg', mime: 'image/jpeg', size: 2000, uploadedAt: '2026-03-01T11:01:00.000Z' },
  ],
  stopId: 1, createdAt: '2026-03-01T08:00:00.000Z', createdBy: 3, updatedAt: null, updatedBy: null, ...over,
})

const summary = (over: Record<string, unknown> = {}) => ({
  startedAt: '2026-03-01T09:00:00.000Z', endedAt: '2026-03-01T14:30:00.000Z', positions: 330, km: 182.4,
  start: { fixTime: '2026-03-01T09:00:00.000Z', latitude: -34.6, longitude: -58.4 },
  end: { fixTime: '2026-03-01T14:30:00.000Z', latitude: -34.9, longitude: -57.9 },
  bateriaEye: null,
  temp: {
    samples: 300, rejected: { all_zero: 3, out_of_range: 1 }, min: -22, max: -15, avg: -19.8, stddev: 1.2, distinctValues: 8,
    coveredMinutes: 310, gapMinutes: 20, coverage: 0.94, constantReading: false, buckets: [],
  },
  ...over,
})

const header = {
  id: 1, deviceId: 9, startedAt: '2026-03-01T09:00:00.000Z', closedAt: '2026-03-01T14:30:00.000Z', notes: 'Ruta sur', verdict: 'deviation' as const,
  distanceM: 182400, coverage: 0.94, snapshotVersion: 2, createdAt: '2026-03-01T08:50:00.000Z', createdBy: 3, closedBy: 4, updatedAt: null, updatedBy: null,
}

/** v2 trip: stop 1 visited with a deviation line, stop 2 without enough data */
export const closedV2: Trip = {
  ...header,
  stops: [
    { id: 1, tripId: 1, position: 0, geofenceId: 5, name: 'Depósito Central', shape: 'circle', addedAt: '2026-03-01T08:51:00.000Z', addedBy: 3 },
    { id: 2, tripId: 1, position: 1, geofenceId: 6, name: 'Sucursal Norte', shape: 'polygon', addedAt: '2026-03-01T08:52:00.000Z', addedBy: 3 },
  ],
  remitos: [remito(), remito({ id: 8, number: 'R-0008', customer: 'Kiosco Norte', destination: null, lines: [], files: [], stopId: 2 })],
  snapshot: {
    summary: summary(),
    lines: [{ lineId: 70, verdict: 'deviation', minutesOutOfRange: 35.5, coverage: 0.94, samples: 300 }],
    stops: {
      minDwellMinutes: 5, mergeGapMinutes: 10, outOfSequence: [],
      items: [
        stop({}),
        stop({ stopId: 2, position: 1, geofenceId: 6, name: 'Sucursal Norte', status: 'insufficient_data', firstArrival: null, lastDeparture: null, visitCount: 0, totalDwellMinutes: 0, temp: null, linkedRemitoIds: [8] }),
      ],
    },
  },
}

/** Closed before stops existed */
export const closedV1: Trip = {
  ...closedV2, snapshotVersion: 1, stops: [], remitos: [remito({ stopId: null })],
  snapshot: { summary: summary(), lines: [{ lineId: 70, verdict: 'compliant', minutesOutOfRange: 0, coverage: 0.94, samples: 300 }] },
  verdict: 'compliant',
}

/** The odometer counter went backwards, so km is unknown */
export const closedInconsistent: Trip = {
  ...closedV2,
  snapshot: { ...(closedV2.snapshot as object), summary: summary({ km: null, kmUnavailable: 'distance_inconsistent' }) },
  distanceM: null,
}

export const openTrip: Trip = { ...closedV2, closedAt: null, closedBy: null, verdict: null, snapshot: null, snapshotVersion: null }

export const stopItem = stop
