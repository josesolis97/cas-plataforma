import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Position, Unit } from '@/api'
import { useLive } from '@/stores/live'
import { createReopenRefresher, refreshLive } from './liveRefresh'

const pos = (unitId: number, time: string, temp: number) => ({ unitId, time, temp }) as unknown as Position
const unit = (id: number, name: string) => ({ id, name }) as unknown as Unit

beforeEach(() => useLive.getState().reset())

describe('refreshLive', () => {
  it('merges fetched positions and units without regressing newer socket data', async () => {
    useLive.getState().setInitial([unit(1, 'old')], [pos(1, '2026-01-01T10:00:00Z', 26)])
    useLive.getState().apply({ positions: [pos(1, '2026-01-01T11:30:00Z', 24.8)] })
    await refreshLive({
      getUnits: async () => [unit(1, 'new')],
      getLatestPositions: async () => [pos(1, '2026-01-01T10:00:00Z', 26), pos(2, '2026-01-01T09:00:00Z', 20)],
    })
    const s = useLive.getState()
    expect(s.units[1]).toMatchObject({ name: 'new' })
    expect(s.positions[1]).toMatchObject({ temp: 24.8 })
    expect(s.positions[2]).toMatchObject({ temp: 20 })
  })

  it('corrects a stale position with a newer fetched one', async () => {
    useLive.getState().setInitial([], [pos(1, '2026-01-01T10:00:00Z', 26)])
    await refreshLive({
      getUnits: async () => [],
      getLatestPositions: async () => [pos(1, '2026-01-01T11:30:00Z', 24.8)],
    })
    expect(useLive.getState().positions[1]).toMatchObject({ temp: 24.8 })
  })

  it('swallows failures', async () => {
    await expect(
      refreshLive({
        getUnits: async () => {
          throw new Error('down')
        },
        getLatestPositions: async () => [],
      }),
    ).resolves.toBeUndefined()
  })
})

describe('createReopenRefresher', () => {
  it('does not refresh on the first open, only when reopening after a drop', () => {
    const refresh = vi.fn()
    const onStatus = createReopenRefresher(refresh)
    onStatus('connecting')
    onStatus('open')
    expect(refresh).not.toHaveBeenCalled()
    onStatus('closed')
    onStatus('connecting')
    expect(refresh).not.toHaveBeenCalled()
    onStatus('open')
    expect(refresh).toHaveBeenCalledTimes(1)
    onStatus('open')
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})
