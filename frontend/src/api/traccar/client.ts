import { playableFile } from '@/lib/media'
import { ApiError, type AlertRule, type LiveHandlers, type PlatformApi, type ServerInfo } from '../types'
import { newDriverUniqueId } from '../../features/drivers/driverId'
import { planDriverChange } from '../../features/drivers/driverPlan'
import { channelsOf, coversRule, isLegacyChannel, isManaged, listOf, MANAGED_BY, mayOverlap } from './coverage'
import { mergeDevice } from './device'
import { newIdleNotification, planGroupIdle } from './idle'
import { reverseGeocode } from './nominatim'
import { toVehicleAlerts } from './vehicleAlerts'
import { planAlertToggle } from '../../features/notifications/unitAlertsLogic'
import { mapLimit } from '../../lib/async'
import { wouldCreateCycle } from '../../lib/groupTree'
import { RETRY_DELAY_MS, isRetryable } from './retry'
import { request } from './request'
import { createWatchdog } from './watchdog'
import {
  fromGeofenceInput,
  IDLE_GROUP_ATTRIBUTE,
  toAuditAction,
  toDriver,
  toEvent,
  toGeofence,
  toGroup,
  toMediaRef,
  toPosition,
  toSummary,
  toUnit,
  toUser,
  type TraccarAction,
  type TraccarDriver,
  type TraccarDevice,
  type TraccarEvent,
  type TraccarGeofence,
  type TraccarGroup,
  type TraccarNotification,
  type TraccarPosition,
  type TraccarSummary,
  type TraccarUser,
} from './mappers'

// Adaptador directo a Traccar (los pedidos viven en request.ts).

// Traccar sirve los archivos en /api/media/{identificador del equipo}/{archivo}, con la misma sesión.
// De los videos .h265 se pide la copia .mp4, que es la que abre el navegador.
const mediaUrl = (unit: { uniqueId: string }, file: string) =>
  `/api/media/${encodeURIComponent(unit.uniqueId)}/${playableFile(file).split('/').map(encodeURIComponent).join('/')}`

const rangeQuery = (unitId: number, from: Date, to: Date) =>
  new URLSearchParams({ deviceId: String(unitId), from: from.toISOString(), to: to.toISOString() })

/** Pedidos nuevos de flota: errores en español sin nombrar al proveedor */
const FRIENDLY = { friendly: true }

const sendJson = (method: 'POST' | 'PUT' | 'DELETE', body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

/** Canales de las alertas: aviso en la app (WebSocket) y push por Firebase */
const ALERT_CHANNELS = 'web,firebase'

/** Atributos de una notificación creada desde esta plataforma */
function managedAttributes(rule: AlertRule) {
  const attributes: Record<string, unknown> = { managedBy: MANAGED_BY, alertKey: rule.key }
  if (rule.alarms) attributes.alarms = rule.alarms.join(',')
  return attributes
}

/** Traccar guarda los tokens push del usuario en el atributo notificationTokens, separados por coma */
async function updatePushTokens(change: (tokens: string[]) => string[]) {
  const user = await request<TraccarUser>('/api/session')
  const tokens = listOf(user.attributes?.notificationTokens)
  const next = change(tokens)
  if (next.length === tokens.length && next.every((t, i) => t === tokens[i])) return
  const attributes = { ...user.attributes }
  if (next.length) attributes.notificationTokens = next.join(',')
  else delete attributes.notificationTokens
  await request(`/api/users/${user.id}`, sendJson('PUT', { ...user, attributes }))
}

const geofenceOrFail = (g: TraccarGeofence) => {
  const geofence = toGeofence(g)
  if (!geofence) throw new ApiError(500, 'server', 'El servidor devolvió una geocerca inválida')
  return geofence
}

/** Unidades por pedido de eventos y pedidos simultáneos */
const FLEET_EVENTS_CHUNK = 50
const FLEET_EVENTS_PARALLEL = 4

/** Reparte una lista larga en tandas (los reportes de Traccar reciben las unidades en la URL) */
const chunks = <T>(items: T[], size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size))

/**
 * Pide varias URLs de reporte (a lo sumo FLEET_EVENTS_PARALLEL a la vez), reintentando una vez lo reintentable.
 * Un lote perdido dejaría el reporte incompleto sin avisar: se falla completo (un 401 se relanza tal cual).
 */
async function requestAll<T>(urls: string[], what: string): Promise<T[]> {
  let failed = 0
  let firstError: unknown = null
  let stop = false
  const results = await mapLimit(urls, FLEET_EVENTS_PARALLEL, async (url) => {
    // Tras un fallo definitivo no tiene sentido seguir pidiendo lotes
    if (stop) return [] as unknown as T
    try {
      try {
        return await request<T>(url)
      } catch (e) {
        if (stop || !isRetryable(e)) throw e
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS))
        if (stop) throw e
        return await request<T>(url)
      }
    } catch (e) {
      failed++
      firstError ??= e
      stop = true
      return [] as unknown as T
    }
  })
  if (firstError instanceof ApiError && firstError.status === 401) throw firstError
  if (failed > 0) {
    const message =
      urls.length === 1
        ? `No se pudieron obtener ${what}. Intentá de nuevo.`
        : `No se pudieron obtener ${what} de ${failed} de ${urls.length} lotes de unidades. Intentá de nuevo.`
    throw new Error(message, { cause: firstError })
  }
  return results
}

/**
 * Silence after which the socket is considered dead and is recycled. Traccar sends a "{}" keepalive on
 * /api/socket roughly every minute when there is no traffic (period not verified against the 6.16 source,
 * so keep generous margin), so 90s without any message means a half-open connection (sleeping device,
 * backgrounded PWA, proxy idle cut) that never fires `onclose` on its own.
 */
export const SOCKET_SILENCE_MS = 90_000

function connectSocket({ onUpdate, onStatus }: LiveHandlers): () => void {
  let socket: WebSocket | null = null
  let retry = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const open = () => {
    onStatus('connecting')
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const ws = new WebSocket(`${protocol}//${location.host}/api/socket`)
    socket = ws

    const closed = () => {
      watchdog.stop()
      if (socket !== ws) return
      socket = null
      if (stopped) return
      onStatus('closed')
      // Reintento con espera creciente: 1s, 2s, 4s… hasta 30s
      timer = setTimeout(open, Math.min(30_000, 1000 * 2 ** retry++))
    }
    // A half-open socket may take minutes to report its close: detach it and go through the normal retry path
    const watchdog = createWatchdog(SOCKET_SILENCE_MS, () => {
      ws.onclose = ws.onmessage = ws.onopen = null
      ws.close()
      closed()
    })

    ws.onopen = () => {
      retry = 0
      watchdog.touch()
      onStatus('open')
    }
    ws.onmessage = (msg) => {
      watchdog.touch()
      const data = JSON.parse(msg.data) as {
        devices?: TraccarDevice[]
        positions?: TraccarPosition[]
        events?: TraccarEvent[]
      }
      onUpdate({
        units: data.devices?.map(toUnit),
        positions: data.positions?.map(toPosition),
        events: data.events?.map(toEvent),
      })
    }
    ws.onclose = closed
  }

  open()
  return () => {
    stopped = true
    clearTimeout(timer)
    socket?.close()
    socket = null
  }
}

export const traccarApi: PlatformApi = {
  async getServerInfo(): Promise<ServerInfo> {
    const s = await request<{
      version: string
      latitude: number
      longitude: number
      zoom: number
      map: string | null
      mapUrl: string | null
      attributes?: Record<string, unknown>
    }>('/api/server')
    const attr = (key: string) => {
      const v = s.attributes?.[key]
      return typeof v === 'string' && v.trim() ? v.trim() : null
    }
    return {
      version: s.version,
      center: { lat: s.latitude, lng: s.longitude },
      zoom: s.zoom || 12,
      timezone: attr('timezone'),
      mapUrl: s.mapUrl?.trim() || null,
      defaultMap: s.map || null,
      mapKeys: { google: attr('googleKey'), mapTiler: attr('mapTilerKey') },
    }
  },

  async getSession() {
    try {
      return toUser(await request<TraccarUser>('/api/session'))
    } catch (e) {
      // Traccar responde 404 cuando no hay sesión
      if (e instanceof ApiError && (e.status === 404 || e.status === 401)) return null
      throw e
    }
  },

  async login(user, password, code) {
    const body = new URLSearchParams({ email: user, password })
    if (code) body.set('code', code)
    return toUser(
      await request<TraccarUser>('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      }),
    )
  },

  async loginWithToken(token) {
    return toUser(await request<TraccarUser>(`/api/session?token=${encodeURIComponent(token)}`))
  },

  async logout() {
    await request('/api/session', { method: 'DELETE' })
  },

  async changePassword(current, next, code) {
    const session = await request<TraccarUser>('/api/session')
    // Defensa en profundidad: la interfaz ya oculta la opción a las cuentas temporales
    if (session.temporary) throw new ApiError(403, 'server', 'Las cuentas temporales no pueden cambiar la contraseña')
    // Verificar la actual reabre la sesión (misma cookie de Traccar, sin cambios en el estado del cliente)
    const body = new URLSearchParams({ email: session.email, password: current })
    if (code) body.set('code', code)
    let raw: TraccarUser
    try {
      raw = await request<TraccarUser>('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      })
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        if (e.code === 'totp_required') {
          throw new ApiError(401, 'totp_required', code ? 'El código o la contraseña actual son incorrectos' : 'Tu cuenta usa verificación en dos pasos. Ingresá el código de verificación.')
        }
        throw new ApiError(401, 'unauthorized', 'La contraseña actual es incorrecta')
      }
      throw e
    }
    // Los usuarios cliente son `readonly`. En Traccar 6.16.0 BaseObjectResource.update solo omite el chequeo de
    // readonly si el usuario de la sesión es igual (User.compare) al enviado, y compare ignora hashedPassword y salt.
    // Por eso el PUT debe ser el objeto crudo sin tocar, con `password` como única diferencia: cualquier otro campo
    // distinto (o un usuario ya mapeado) se rechaza.
    try {
      await request(`/api/users/${raw.id}`, sendJson('PUT', { ...raw, password: next }), FRIENDLY)
    } catch (e) {
      // Con la contraseña ya verificada, un 400/403 suele ser una edición concurrente del usuario que rompe esa comparación
      if (e instanceof ApiError && (e.status === 400 || e.status === 403)) {
        throw new ApiError(e.status, 'server', 'No se pudo guardar la contraseña. Reintentá.')
      }
      throw e
    }
  },

  async getUnits() {
    return (await request<TraccarDevice[]>('/api/devices')).map(toUnit)
  },

  async updateUnitAttributes(unitId, patch) {
    // Se parte del equipo actual: el PUT de Traccar reemplaza el objeto completo
    const current = await request<TraccarDevice>(`/api/devices/${unitId}`)
    const attributes = { ...current.attributes }
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete attributes[key]
      else attributes[key] = value
    }
    return toUnit(await request<TraccarDevice>(`/api/devices/${unitId}`, sendJson('PUT', { ...current, attributes })))
  },

  async getLatestPositions() {
    return (await request<TraccarPosition[]>('/api/positions')).map(toPosition)
  },

  async getGroups() {
    return (await request<TraccarGroup[]>('/api/groups')).map(toGroup)
  },

  async createGroup(name, parentId) {
    return toGroup(await request<TraccarGroup>('/api/groups', sendJson('POST', { name, groupId: parentId ?? 0 }), FRIENDLY))
  },

  async updateGroup(id, patch) {
    // Se rechaza antes de escribir: mover un grupo dentro de sí mismo o de un subgrupo genera un ciclo
    if (typeof patch.parentId === 'number') {
      const groups = (await request<TraccarGroup[]>('/api/groups', {}, FRIENDLY)).map(toGroup)
      if (wouldCreateCycle(id, patch.parentId, groups)) throw new ApiError(400, 'server', 'No se puede mover un grupo dentro de sí mismo o de uno de sus subgrupos.')
    }
    // Se parte del grupo actual: el PUT de Traccar reemplaza el objeto completo (0 = sin padre)
    const current = await request<TraccarGroup>(`/api/groups/${id}`, {}, FRIENDLY)
    const body = {
      ...current,
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.parentId !== undefined && { groupId: patch.parentId ?? 0 }),
    }
    return toGroup(await request<TraccarGroup>(`/api/groups/${id}`, sendJson('PUT', body), FRIENDLY))
  },

  async deleteGroup(id) {
    await request(`/api/groups/${id}`, { method: 'DELETE' }, FRIENDLY)
  },

  async setGroupIdle(groupId, minutes) {
    // Avisos primero: si fallan, el grupo no queda marcado como activado sin aviso
    const [linked, mine] = await Promise.all([
      request<TraccarNotification[]>(`/api/notifications?groupId=${groupId}`, {}, FRIENDLY),
      request<TraccarNotification[]>('/api/notifications', {}, FRIENDLY),
    ])
    const plan = planGroupIdle(linked, mine, minutes)
    const link = (notificationId: number, method: 'POST' | 'DELETE') =>
      request('/api/permissions', sendJson(method, { groupId, notificationId }), FRIENDLY)
    if (plan.kind === 'link') await link(plan.notificationId, 'POST')
    if (plan.kind === 'create') {
      const created = await request<TraccarNotification>('/api/notifications', sendJson('POST', newIdleNotification(ALERT_CHANNELS)), FRIENDLY)
      await link(created.id, 'POST')
    }
    if (plan.kind === 'unlink') for (const id of plan.notificationIds) await link(id, 'DELETE')
    // El PUT de Traccar reemplaza el grupo completo: se parte del actual y solo se cambia el atributo
    const current = await request<TraccarGroup>(`/api/groups/${groupId}`, {}, FRIENDLY)
    const attributes = { ...current.attributes }
    if (minutes === null) delete attributes[IDLE_GROUP_ATTRIBUTE]
    else attributes[IDLE_GROUP_ATTRIBUTE] = minutes
    await request(`/api/groups/${groupId}`, sendJson('PUT', { ...current, attributes }), FRIENDLY)
  },


  async getGroupUsage(id, opts) {
    // /devices no filtra por grupo: se filtra acá (solo se ven las unidades del usuario, salvo `all`)
    const [devices, groups] = await Promise.all([
      request<TraccarDevice[]>(opts?.all ? '/api/devices?all=true' : '/api/devices', {}, FRIENDLY),
      request<TraccarGroup[]>('/api/groups', {}, FRIENDLY),
    ])
    return {
      devices: devices.filter((d) => d.groupId === id).length,
      childGroups: groups.filter((g) => g.groupId === id).length,
    }
  },

  async setUnitGroup(unitId, groupId) {
    const current = await request<TraccarDevice>(`/api/devices/${unitId}`, {}, FRIENDLY)
    const body = mergeDevice(current, { groupId })
    return toUnit(await request<TraccarDevice>(`/api/devices/${unitId}`, sendJson('PUT', body), FRIENDLY))
  },

  async getDrivers() {
    return (await request<TraccarDriver[]>('/api/drivers', {}, FRIENDLY)).map(toDriver)
  },

  async createDriver(name) {
    const body = { name, uniqueId: newDriverUniqueId(), attributes: { managedBy: MANAGED_BY } }
    return toDriver(await request<TraccarDriver>('/api/drivers', sendJson('POST', body), FRIENDLY))
  },

  async renameDriver(id, name) {
    const current = await request<TraccarDriver>(`/api/drivers/${id}`, {}, FRIENDLY)
    return toDriver(await request<TraccarDriver>(`/api/drivers/${id}`, sendJson('PUT', { ...current, name }), FRIENDLY))
  },

  async deleteDriver(id) {
    await request(`/api/drivers/${id}`, { method: 'DELETE' }, FRIENDLY)
  },

  async getUnitDriverIds(unitId) {
    return (await request<TraccarDriver[]>(`/api/drivers?deviceId=${unitId}`, {}, FRIENDLY)).map((d) => d.id)
  },

  async setUnitDriver(unitId, driverId) {
    // Se lee el estado fresco; se desvincula uno por uno y recién después se vincula (peor caso: sin conductor)
    const linked = await traccarApi.getUnitDriverIds(unitId)
    const { unlink, link } = planDriverChange(linked, driverId)
    for (const id of unlink) await request('/api/permissions', sendJson('DELETE', { deviceId: unitId, driverId: id }), FRIENDLY)
    if (link !== null) await request('/api/permissions', sendJson('POST', { deviceId: unitId, driverId: link }), FRIENDLY)
  },

  async unlinkUnitDriver(unitId, driverId) {
    await request('/api/permissions', sendJson('DELETE', { deviceId: unitId, driverId }), FRIENDLY)
  },

  async getUnitAlerts(unitId, ancestorGroupIds) {
    const ids = async (query: string) =>
      new Set((await request<TraccarNotification[]>(`/api/notifications?${query}`, {}, FRIENDLY)).map((n) => n.id))
    const [visible, direct, ...byGroup] = await Promise.all([
      request<TraccarNotification[]>('/api/notifications', {}, FRIENDLY),
      ids(`deviceId=${unitId}`),
      ...ancestorGroupIds.map((g) => ids(`groupId=${g}`)),
    ])
    return toVehicleAlerts(visible, direct, new Set(byGroup.flatMap((s) => [...s])))
  },

  async setUnitAlert(unitId, notificationId, enabled) {
    // Estado fresco del servidor: una pestaña vieja no escribe ni falla
    const linked = (await request<TraccarNotification[]>(`/api/notifications?deviceId=${unitId}`, {}, FRIENDLY)).some(
      (n) => n.id === notificationId,
    )
    const plan = planAlertToggle(linked, enabled)
    if (plan === 'noop') return
    await request('/api/permissions', sendJson(plan === 'link' ? 'POST' : 'DELETE', { deviceId: unitId, notificationId }), FRIENDLY)
  },

  async getGeofences() {
    return (await request<TraccarGeofence[]>('/api/geofences')).flatMap((g) => toGeofence(g) ?? [])
  },

  async createGeofence(input) {
    return geofenceOrFail(await request<TraccarGeofence>('/api/geofences', sendJson('POST', fromGeofenceInput(input))))
  },

  async updateGeofence(id, input) {
    // Se parte de la geocerca actual para no perder atributos que esta app no edita
    const current = await request<TraccarGeofence>(`/api/geofences/${id}`)
    const body = { ...current, ...fromGeofenceInput(input, current), id }
    return geofenceOrFail(await request<TraccarGeofence>(`/api/geofences/${id}`, sendJson('PUT', body)))
  },

  async deleteGeofence(id) {
    await request(`/api/geofences/${id}`, { method: 'DELETE' })
  },

  async getLinkedGeofenceIds(target) {
    const q = 'unitId' in target ? `deviceId=${target.unitId}` : `groupId=${target.groupId}`
    return (await request<TraccarGeofence[]>(`/api/geofences?${q}`)).map((g) => g.id)
  },

  async updateGeofenceLinks({ geofenceId, addUnits, removeUnits, addGroups, removeGroups }) {
    const links = (units: number[], groups: number[]) => [
      ...units.map((deviceId) => ({ deviceId, geofenceId })),
      ...groups.map((groupId) => ({ groupId, geofenceId })),
    ]
    const add = links(addUnits, addGroups)
    const remove = links(removeUnits, removeGroups)
    if (add.length) await request('/api/permissions/bulk', sendJson('POST', add))
    if (remove.length) await request('/api/permissions/bulk', sendJson('DELETE', remove))
  },

  async getWebAlerts(rules) {
    const all = await request<TraccarNotification[]>('/api/notifications')
    return rules.map((rule) => {
      const matching = all.filter((n) => coversRule(n, rule))
      return {
        key: rule.key,
        type: rule.type,
        enabled: matching.length > 0,
        managed: matching.length > 0 && matching.every((n) => isManaged(n, rule)),
        push: matching.some((n) => channelsOf(n).includes('firebase')),
        mayOverlap: mayOverlap(rule, all),
      }
    })
  },

  async setWebAlert(rule, enabled) {
    if (enabled) {
      const attributes = managedAttributes(rule)
      // always: aplica a todas las unidades del usuario, sin asignarlas una por una
      await request(
        '/api/notifications',
        sendJson('POST', { type: rule.type, always: true, notificators: ALERT_CHANNELS, attributes }),
      )
      return
    }
    const all = await request<TraccarNotification[]>('/api/notifications')
    const mine = all.filter((n) => isManaged(n, rule))
    await Promise.all(mine.map((n) => request(`/api/notifications/${n.id}`, { method: 'DELETE' })))
  },

  async upgradeAlertsToPush() {
    const all = await request<TraccarNotification[]>('/api/notifications')
    const old = all.filter(
      (n) => n.attributes?.managedBy === MANAGED_BY && !isLegacyChannel(n) && !channelsOf(n).includes('firebase'),
    )
    await Promise.all(
      old.map((n) => request(`/api/notifications/${n.id}`, sendJson('PUT', { ...n, notificators: ALERT_CHANNELS }))),
    )
  },

  async addPushToken(token) {
    await updatePushTokens((tokens) => (tokens.includes(token) ? tokens : [...tokens, token]))
  },

  async removePushToken(token) {
    await updatePushTokens((tokens) => tokens.filter((t) => t !== token))
  },

  async sendTestPush() {
    await request('/api/notifications/test/firebase', { method: 'POST' })
  },

  async getFleetEvents(target, from, to, types) {
    // Un grupo (con sus subgrupos) va en un solo pedido; las unidades, en tandas
    const batches = Array.isArray(target) ? chunks(target, FLEET_EVENTS_CHUNK) : [target]
    const urls = batches.map((batch) => {
      const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })
      if (Array.isArray(batch)) batch.forEach((id) => q.append('deviceId', String(id)))
      else q.append('groupId', String(batch.groupId))
      types.forEach((t) => q.append('type', t))
      return `/api/reports/events?${q}`
    })
    const results = await requestAll<TraccarEvent[]>(urls, 'los eventos')
    return results
      .flat()
      .map(toEvent)
      .sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
  },

  async getAuditActions(from, to) {
    const q = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() })
    const actions = (await request<TraccarAction[]>(`/api/audit?${q}`)).map(toAuditAction)
    return actions.sort((a, b) => Date.parse(b.time) - Date.parse(a.time))
  },

  async getRoute(unitId, from, to) {
    const q = rangeQuery(unitId, from, to)
    return (await request<TraccarPosition[]>(`/api/positions?${q}`)).map(toPosition)
  },

  async getRouteReport(unitId, from, to, signal) {
    const q = rangeQuery(unitId, from, to)
    return (await request<TraccarPosition[]>(`/api/reports/route?${q}`, { headers: { Accept: 'application/json' }, signal })).map(toPosition)
  },

  async getEvents(unitId, from, to) {
    const q = rangeQuery(unitId, from, to)
    return (await request<TraccarEvent[]>(`/api/reports/events?${q}`)).map(toEvent)
  },

  async getDailySummary(unitId, from, to) {
    const q = rangeQuery(unitId, from, to)
    q.set('daily', 'true')
    const rows = await request<TraccarSummary[]>(`/api/reports/summary?${q}`)
    return rows.map((r) => ({ ...toSummary([r]), day: r.startTime }))
  },

  geocode: reverseGeocode,

  async getMedia(unit, from, to) {
    const q = rangeQuery(unit.id, from, to)
    q.set('type', 'media')
    const events = await request<TraccarEvent[]>(`/api/reports/events?${q}`)
    return events
      .flatMap((e) => {
        const ref = toMediaRef(e)
        return ref ? [{ ...ref, url: mediaUrl(unit, ref.file), time: e.eventTime, positionId: e.positionId || null }] : []
      })
      .reverse()
  },

  mediaUrl,

  connectLive: connectSocket,
}
