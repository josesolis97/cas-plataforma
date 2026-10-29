# cas-wait

Site wait-time detection for the CAS platform. Read-only against Traccar: nothing in this service ever writes to it.

The pure domain lives in `src/{wkt,geo,sensor,machine,localdate}.ts`. The runtime is the detector loop (`detector.ts`, `traccar.ts`, `store.ts`), the HTTP skeleton (`server.ts`, `session.ts`) and `main.ts`. The geofence config routes live in `geofenceRoutes.ts`, the sensor routes in `sensorRoutes.ts` and the live view in `liveRoutes.ts`; the report in `reportRoutes.ts` and the 12-month purge in `retention.ts`; the push routes arrive in a later PR.

## Runtime

```
Traccar --GET Bearer--> detector --> machine (pure) --> SQLite /data/wait.db
SPA --cookie--> nginx /wait-api/ --> server (checks the caller against Traccar with the caller's own cookie)
```

### Configuration (`.env.example`)

| Variable | Default | Notes |
| --- | --- | --- |
| `WAIT_TRACCAR_TOKEN` | empty | Token of the technical Traccar user. **Empty or malformed: the detector stays off, logs a warning and the API keeps serving** (health says why). Sent only as `Authorization: Bearer`, never in a URL, a log or an error body. |
| `WAIT_POLL_MS` | 30000 | Detector cycle. |
| `WAIT_GAP_FACTOR` | 3 | A gap before an entry longer than factor x poll marks it low confidence. |
| `WAIT_TZ` | America/Argentina/Buenos_Aires | Defines a "day" (report filters, retention). The generic `TZ` is not read. |
| `WAIT_DATA_DIR` | /data | Database and `backup/` snapshots. |
| `WAIT_TRACCAR_TIMEOUT_MS` | 15000 | Per Traccar request. |
| `WAIT_PUBLIC_URL` | https://gps.castecnologia.com.ar | Writes must carry a same-origin `Origin`/`Referer`. |
| `WAIT_FCM_*` | empty | Push credentials, all three or none (a later PR). |

### Detector cycle

Every `WAIT_POLL_MS`, one cycle at a time: `devices?all=true`, `geofences?all=true`, `positions?id=` in chunks of 50 for the devices whose `positionId` moved, then per device `processFixes`, then `tick`, then `reconcile`. The end of each successful cycle is persisted (`lastCycleAt`).

- A failed devices or geofences fetch fails the whole cycle: nothing is closed, no tick runs. An empty list never closes waits either.
- Caller visibility: the caller's device and geofence lists are read with `all=true` (without it Traccar lists only the entities LINKED to the user, even for administrators; with it an administrator gets everything and anyone else the same permission-filtered list). `?id=` is never used for visibility: it ignores `all`.
- Replay (`positions?deviceId&from&to`) rebuilds what happened between polls. Priority: devices whose containment changed, then devices with an open sensor-mode wait; at most 40 per cycle, 250 ms apart. A device whose replay fails is skipped and retried next cycle.
- Backoff after a failed cycle: transient 30 s, 60 s, 120 s up to 5 min; auth 15 min (error log); protocol or unexpected 5 min.
- Fix times are clamped to the position's `serverTime`.

### Known miss

A unit that enters AND leaves a controlled geofence between two polls with no containment change visible in the latest position is not detected: replay is only triggered by a containment change or an open sensor-mode wait.

### Retention

`retention.ts` deletes CLOSED waits whose exit (`ended_at`) is older than 12 calendar months before today in `WAIT_TZ` (local midnight, `retentionCutoff`) together with their pending outbox rows, once at start and then every 24 h, in batches of 500 waits per transaction (yielding between batches so the detector's writes are not blocked; the partial index `waits_closed_ended` serves the scan). Open waits are never purged. It logs `wait.retention.done` with the counts and the cutoff; a failure is logged and never stops the service.

### Backups

`/data/backup/wait-YYYY-MM-DD.db` holds the 7 newest `VACUUM INTO` snapshots (one per local day, the first good one of the day wins). They live on the SAME volume: they protect against a bad write, not against losing the volume. Back up the volume `cas-plataforma_cas-wait-data` from the host and verify a restore before marking any geofence as controlled.

Restore: stop the service, replace `/data/wait.db` (and remove `wait.db-wal` / `wait.db-shm`) with a snapshot or the host backup, start the service. The detector resumes from the stored cursors.

### Deploy

```
docker compose -f docker-compose.server.yml up -d --no-deps --build wait
```

Rollback: remove the `wait` service and the `/wait-api/` location in `frontend/nginx.conf`.

## Domain rules

- **Controlled geofences only.** The machine receives only controlled geofences; anything else never opens a wait.
- **Cycle ordering.** Each poll cycle runs `processFixes`, then `tick(waits, now, ctx, lastCycleAt)`, then `reconcile`. Fixes first so an exit or sensor fix wins over a clock-based check; `reconcile` last so a wait closed by configuration or device removal is judged on its final state.
- **Exceeded once per wait.** A wait is exceeded when its waiting time strictly passes its snapshot threshold with no sensor yet, or when the sensor fires after the limit. The threshold is snapshotted at open and never changes, also across merges.
- **Push suppression (interpretation of WD-17).** The spec says "older than 6 h at first detection". `tick` receives `lastCycleAt` (end of the previous successful cycle, null on a cold start) and suppresses the push only when BOTH hold: the wait is older than 6 h at detection AND the crossing fell inside an outage, meaning the gap since `lastCycleAt` is longer than `max(WAIT_GAP_FACTOR x poll, 5 min)` or there was no previous cycle. A short restart, a normal backoff (up to 5 min) or a long-threshold wait (for example 8 h) crossed during normal operation still pushes once. Boundaries are strict: age exactly 6 h and a gap exactly at the tolerance still push.
- **Recorded without a push.** A crossing observed only after the sensor fired, on an exit, or when `reconcile` closes the wait is stored as exceeded (report only) and emits an effect with `push: false`.
- **Merge window.** A re-entry up to 10:00 inclusive after an exit reopens the same wait; only `end_reason = exit` waits can reopen.
- **Low confidence.** Set on bootstrap, when the gap before the entry fix exceeds `WAIT_GAP_FACTOR x poll`, and when the geofence became controlled after the device's previous fix (`controlledSince`).
- **Sensor state.** The previous sensor value is stored as `{ key, value }` and is reset when the configured key changes or the sensor is removed, so a re-added sensor never fires on stale state. The wait's mode is frozen once `sensor_at` is set.
- **Invalid fixes.** A fix with `valid = false` or non-finite coordinates never changes containment; the sensor is still evaluated.
- **Known limit.** Polygon containment is planar ray casting and is not antimeridian-safe (not applicable to Argentina).

## Geofence config API

| Route | Who | Notes |
| --- | --- | --- |
| `GET /wait-api/geofences` | any session | `{canEdit, items:[{geofenceId, controlled, thresholdMin}]}` for the geofences the caller sees in Traccar. No row means `controlled:false, thresholdMin:null`. `canEdit` is `!readonly` (the session flag only). |
| `PUT /wait-api/geofences/:id` | session without `readonly`, geofence visible (fresh read) | Body `{controlled:boolean, thresholdMin?:integer 1..1440}`. `thresholdMin` is required when `controlled` is true; switching off a never-configured geofence stores and returns `null`. Errors: `invalid_body`, `invalid_controlled`/`invalid_threshold` (with `field`), `unsupported_shape` (LINESTRING or multi-ring, only when switching ON), `invalid_area` (Traccar sent no area), `404 not_found` for an invisible or missing geofence. |
| `GET /wait-api/devices/:id/attributes` | Traccar administrator, device visible | `{attributes:[{key, value, type}]}`: the primitive attributes of the device's latest position, read with the caller's cookie (`GET /api/positions?deviceId=`; the device was already checked against the caller's `all=true` list), so the admin picks a real key. Keys must be safe identifiers; at most 200; string samples cut at 64 characters. Empty when the device has no position. |
| `GET /wait-api/devices/:id/sensor` | administrator, device visible | `{sensor: null \| {attributeKey, mode, value}}`. |
| `PUT /wait-api/devices/:id/sensor` | administrator without `readonly`, device visible (fresh) | Body `{attributeKey, mode:"equals"\|"rising", value:boolean\|number\|string}`. Key: `[A-Za-z_][A-Za-z0-9_]*`, max 64, never an `Object.prototype` member. String value: non-empty, max 64; numbers finite. Errors: `invalid_body`, `invalid_attribute_key`/`invalid_mode`/`invalid_value` (with `field`); nothing is saved on error. Changing the key forgets the device's stored previous value. A change applies to later fixes only; it never alters an open wait's `sensor_at`. |
| `DELETE /wait-api/devices/:id/sensor` | administrator without `readonly`, device visible | 204, idempotent. Also forgets the stored previous value. |
| `GET /wait-api/waits/live` | any session | `{asOf, detector:{enabled}, counts:{waiting, exceeded}, items}`. Items: every open wait of a unit the caller sees, then (`status:"closed"`) the waits that ended by `exit` within the last 10 minutes (the merge window; the unit may still come back). Each item: `id, status, deviceId, deviceName, geofenceId, geofenceName, startedAt, sensorAt, endedAt, waitMinutes, thresholdMin, exceeded, phase (waiting\|operation), noSignal, lowConfidence`. Visibility follows the DEVICE; when the caller cannot see the geofence its name is `Geocerca de otro cliente` and `geofenceId` is `null`. `counts` cover OPEN waits only, computed after that filtering (`exceeded` = the open ones already marked exceeded). `noSignal` = open and the device's last position of any kind is more than 2 h old. `detector.enabled` is false while the service token is not configured (the reason is not exposed). |
| `GET /wait-api/waits` | any session | The report. Query: `from`, `to` (required, `YYYY-MM-DD`, Buenos Aires days of the ENTRY time, at most 92 days inclusive), `deviceId`, `geofenceId` (repeatable or comma-separated), `exceeded=1`, `sinOperacion=1`. Filters combine with AND. Answer `{truncated, items}`, newest entry first, capped at 5000 items (the cap is on rows; the range cap is 92 days) (`truncated:true` when more matched). Each item: `id, status, deviceId, deviceName, geofenceId, geofenceName, startedAt, sensorAt, endedAt, waitMinutes, operationMinutes, thresholdMin (the wait's snapshot), exceeded, sinOperacion, lowConfidence, endReason`. Visibility follows the DEVICE and is applied before the cap; an invisible geofence keeps the row with the name `Geocerca de otro cliente` and `geofenceId: null`; filtering by an id the caller cannot see returns nothing. Errors: `400 invalid_date`, `invalid_range` (from after to), `range_too_large`, `invalid_id`, `invalid_filter`. |

Sensor routes answer `403 admin_only` to non-admins before looking at the device, so an id cannot be probed. For writes the order is: `readonly` 403 first, then `admin_only` 403 (a readonly non-admin gets `readonly`). The attributes list leaves out numbers whose absolute value exceeds 1e15 (IMEI-like ids) and flags strings cut at 64 characters with `truncated:true`: the same limits PUT enforces. `true`, `"true"` and `"True"` trigger identically (the sensor compares text, case-insensitively and numerically).

Visibility is always read with the caller's own cookie; cas-wait never writes to Traccar. `controlled_since` (column) moves only when the geofence is switched on, so a threshold-only edit does not make later entries look low-confidence.
