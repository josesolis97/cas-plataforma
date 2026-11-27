import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { dayjs } from '@/lib/format'
import type { StopProgressEntry } from './service'
import { ExtraVisits, StopProgressBadge } from './StopProgressBadge'

const hm = (iso: string) => dayjs(iso).format('HH:mm')
const A = '2026-03-01T10:05:00.000Z'
const B = '2026-03-01T11:40:00.000Z'
const entry = (over: Partial<StopProgressEntry> = {}): StopProgressEntry => ({
  stopId: 1, status: 'pending', supported: true, arrivalAt: null, arrivalClipped: false, departureAt: null, extraVisits: [], ...over,
})

describe('StopProgressBadge', () => {
  it('renders the state of each stop (S27)', () => {
    expect(renderToStaticMarkup(<StopProgressBadge entry={entry()} />)).toContain('Pendiente')
    expect(renderToStaticMarkup(<StopProgressBadge entry={entry({ status: 'inside', arrivalAt: A })} />)).toContain(`En la parada (desde ${hm(A)})`)
    expect(renderToStaticMarkup(<StopProgressBadge entry={entry({ status: 'completed', arrivalAt: A, departureAt: B })} />)).toContain(`Terminada (${hm(A)} - ${hm(B)})`)
  })
})

describe('ExtraVisits', () => {
  it('lists later visits under "Otras visitas" without mentioning emails (S28)', () => {
    const html = renderToStaticMarkup(<ExtraVisits visits={[{ arrivalAt: A, departureAt: B }, { arrivalAt: B, departureAt: null }]} />)
    expect(html).toContain('Otras visitas')
    expect(html).toContain(`${hm(A)} - ${hm(B)}`)
    expect(html).toContain(`desde ${hm(B)}`)
    expect(html.toLowerCase()).not.toMatch(/mail|correo|aviso/)
  })

  it('renders nothing without later visits', () => {
    expect(renderToStaticMarkup(<ExtraVisits visits={[]} />)).toBe('')
  })
})
