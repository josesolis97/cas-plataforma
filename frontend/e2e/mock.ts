import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { BrowserContext, Page, Route } from '@playwright/test'

// Every network request of the app is answered here. Nothing may reach the real Traccar server or
// the internet: anything that is not the local Vite server and has no mock is aborted and logged.

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(path.join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8')) as T

/** Fixed clock: relative times ("hace 2 min") and the header clock stay identical between runs */
export const NOW = '2026-10-15T15:00:00-03:00'

export type Role = 'admin' | 'user' | 'readonly' | 'anonymous'

// 1x1 transparent PNG, for raster tiles and icons
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const MAP_STYLE = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#0b0f14' } }] }

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

type Handler = (url: URL, method: string, role: Role) => unknown | undefined

/**
 * OSRM /match answered from the request itself: every coordinate is "snapped" onto itself, and `detour` (degrees of
 * latitude) adds a vertex between each pair so a test can tell the matched geometry from the straight line.
 */
export function osrmMatch(pathname: string, detour = 0) {
  const coords = pathname.replace('/osrm/match/', '').split(';').map((c) => c.split(',').map(Number) as [number, number])
  const geometry = coords.flatMap((c, i) => {
    const next = coords[i + 1]
    return next && detour ? [c, [(c[0] + next[0]) / 2, (c[1] + next[1]) / 2 + detour]] : [c]
  })
  return {
    code: 'Ok',
    matchings: [{ confidence: 1, geometry: { type: 'LineString', coordinates: geometry } }],
    tracepoints: coords.map((location, i) => ({ location, matchings_index: 0, waypoint_index: i })),
  }
}

/** Mocked backend routes. Returning undefined means "no mock": the request is aborted and logged */
const apiHandler: Handler = (url, method, role) => {
  const p = url.pathname
  if (p === '/api/session') {
    if (method === 'DELETE') return null
    if (role === 'anonymous') return undefined
    return fixture<Record<string, unknown>>('users')[role]
  }
  // Live waits (cas-wait): quiet by default (nothing waiting, so the shell indicator stays hidden). Specs that need waits override this route.
  if (p === '/wait-api/waits/live') return fixture('waitLive')
  // Wait report (cas-wait): quiet by default, no waits. Specs that need rows override this route.
  if (p === '/wait-api/waits') return { truncated: false, items: [] }
  // Wait control (cas-wait): quiet by default, nothing controlled. Specs that need data override these routes.
  if (p === '/wait-api/geofences') return method === 'GET' ? { ...fixture<Record<string, unknown>>('waitGeofences'), canEdit: role !== 'readonly' } : {}
  // Unit sensor (cas-wait): admins only, quiet by default (no sensor configured). Specs that save one override these routes.
  if (/^\/wait-api\/devices\/\d+\/sensor$/.test(p)) return method === 'GET' ? { sensor: null } : {}
  if (/^\/wait-api\/devices\/\d+\/attributes$/.test(p)) return fixture('waitAttributes')
  if (method !== 'GET') return {}
  if (p === '/api/server') return fixture('server')
  if (p === '/api/devices') return fixture('devices')
  if (p === '/api/positions') return url.searchParams.has('from') ? fixture('route') : fixture('positions')
  if (p === '/api/groups') return fixture('groups')
  if (p === '/api/geofences') return fixture('geofences')
  if (p === '/api/drivers') return fixture('drivers')
  if (p === '/api/notifications') return fixture('notifications')
  // The geofence report asks for enter/exit events by geofence type; every other caller gets the generic fixture
  if (p === '/api/reports/events') return url.searchParams.getAll('type').some((t) => t === 'geofenceEnter' || t === 'geofenceExit') ? fixture('geofenceEvents') : fixture('events')
  if (p === '/api/reports/summary') return fixture('summary')
  if (p === '/api/audit') return fixture('auditActions')
  if (p === '/audit/visits') return fixture('visits')
  if (p === '/share-api/mine') return fixture<Record<string, unknown>[]>('shares').map(({ ownerName: _n, ownerEmail: _e, ...mine }) => mine)
  if (p === '/share-api/all') return fixture('shares')
  if (p.startsWith('/odometer-api/meter/')) return fixture<{ meter: unknown }>('odometer').meter
  if (p === '/odometer-api/trips') return fixture<{ trips: unknown }>('odometer').trips
  if (p === '/odometer-api/daily') return fixture<{ daily: unknown }>('odometer').daily
  // Quiet by default (no alerts, so the shell indicator stays hidden); specs that need alerts override this route
  if (p === '/docs-api/expiries') return fixture('expiries')
  if (/^\/docs-api\/devices\/\d+\/documents$/.test(p)) return fixture('documents')
  if (p === '/nominatim/search') return [
    { place_id: 101, lat: '-34.5455', lon: '-58.4651', display_name: 'Avenida del Libertador, 6562, Núñez, Buenos Aires, Argentina', address: { road: 'Avenida del Libertador', house_number: '6562', suburb: 'Núñez', city: 'Buenos Aires' } },
    { place_id: 102, lat: '-34.4', lon: '-58.5', display_name: 'Avenida del Libertador, 6562, Vicente López, Buenos Aires, Argentina', address: { road: 'Avenida del Libertador', house_number: '6562', city: 'Vicente López' } },
  ]
  if (p.startsWith('/osrm/match/')) return osrmMatch(p)
  if (p === '/nominatim/reverse') return { display_name: 'Av. Del Libertador 6562, Núñez', address: { road: 'Av. Del Libertador', house_number: '6562', suburb: 'Núñez', city: 'Buenos Aires' } }
  return undefined
}

const BACKEND = /^\/(api|odometer-api|share-api|docs-api|wait-api|nominatim|osrm)\//
const isBackend = (p: string) => BACKEND.test(p) || p.startsWith('/audit/')

/** Hosts the app talks to for the map and fonts: answered with empty-but-valid payloads */
const MAP_HOSTS = /(openfreemap\.org|maptiler\.com|arcgisonline\.com|google\.com|googleapis\.com)$/

export async function installMocks(page: Page, role: Role, unmocked: Set<string>) {
  const context: BrowserContext = page.context()
  const origin = new URL(process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4173').origin

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    const method = route.request().method()

    if (url.origin === origin && !isBackend(url.pathname)) return route.continue()

    if (url.origin === origin) {
      const body = apiHandler(url, method, role)
      if (body !== undefined) return json(route, body)
      // Traccar answers 404 when there is no session: the login screen relies on it
      if (url.pathname === '/api/session' && role === 'anonymous') return json(route, {}, 404)
      unmocked.add(`${method} ${url.pathname}`)
      return route.abort()
    }

    if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' })
    if (MAP_HOSTS.test(url.hostname)) {
      if (url.pathname.startsWith('/styles/') || url.pathname.endsWith('style.json')) return json(route, MAP_STYLE)
      if (url.pathname.includes('/fonts/')) return route.fulfill({ status: 404, body: '' })
      return route.fulfill({ contentType: 'image/png', body: PNG })
    }
    unmocked.add(`${method} ${url.host}${url.pathname}`)
    return route.abort()
  })

  // Live socket: accepted and silent, so the app shows "En vivo" and never reconnects
  await page.routeWebSocket(/\/api\/socket/, () => {})
  await page.clock.setFixedTime(new Date(NOW))
}
