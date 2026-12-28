# cas-odometer

Daily km snapshots per device and a shared trip meter ("Parcial" with "Poner a cero") for the CAS platform.
It only ever sends `GET` requests to Traccar. Internal service: no published port, nginx proxies `/odometer-api/`.

## Provision (once, by an operator)

1. In Traccar create a dedicated technical user:
   - NOT an administrator, with the `readonly` flag set.
   - Linked to ALL devices (directly or through a group/manager scope).
   - Time zone preference `America/Argentina/Buenos_Aires`.
   - Generate an API token for it (user settings, "Token").
2. Create `cas-odometer/.env` (never commit it) with the variables below. The file is optional for compose: if it is
   missing, every other service still starts, and this one runs with its scheduler disabled (no token), serving only
   what is already stored.
3. Every time a new device is added to Traccar, link it to the technical user too. Otherwise the
   service cannot see it: it gets no daily km and no meter baseline.

## Environment variables

| Variable | Default | Notes |
|---|---|---|
| `ODOMETER_TRACCAR_TOKEN` | (empty) | Bearer token of the technical user. Empty: scheduled jobs and anything needing Traccar are disabled, stored data is still served |
| `ODOMETER_PUBLIC_URL` | `https://gps.castecnologia.com.ar` | Browser writes must come from this origin (CSRF). It must match the browser `Origin` EXACTLY (scheme, host and port, no path): a mismatch makes every POST/PATCH/DELETE answer 403 `forbidden_origin`. Set in compose |
| `TRACCAR_URL` | `http://traccar-app:8082` | Set in compose |
| `ODOMETER_TZ` | `America/Argentina/Buenos_Aires` | Defines what a "day" is |
| `ODOMETER_DB_PATH` | `/data/odometer.db` | SQLite file, lives in the `cas-odometer-data` volume |
| `ODOMETER_BACKFILL_DAYS` | `90` | Days filled on first launch |
| `ODOMETER_TRACCAR_TIMEOUT_MS` | `15000` | Per-request timeout against Traccar |
| `PORT` | `3000` | |

## Deploy

Always target the services explicitly. NEVER run a bare `docker compose up -d`.

```sh
docker compose -f docker-compose.server.yml up -d --no-deps odometer
docker compose -f docker-compose.server.yml up -d --no-deps --build web
```

The second command rebuilds the web container so nginx picks up the `/odometer-api/` location.

## Smoke checks

```sh
# Liveness from inside the network (the container healthcheck does the same)
docker exec cas-odometer wget -qO- http://127.0.0.1:3000/odometer-api/health

# Health must NOT be public: expect 404
curl -s -o /dev/null -w '%{http_code}\n' https://gps.castecnologia.com.ar/odometer-api/health

# Without a session: expect 401
curl -s -o /dev/null -w '%{http_code}\n' https://gps.castecnologia.com.ar/odometer-api/meter/1

docker logs --tail 50 cas-odometer
```

After the first start the scheduler backfills the last 90 days (about one request per day plus a short pause), so
`health` reports the scheduler state (`lastSuccessAt`) once it has finished.

## API (prefix `/odometer-api`, JSON, cookie authenticated)

All answers carry `cache-control: no-store`. Errors are `{ "error": "<code>" }`; UI text is the frontend's job.
The user's own Traccar session (cookie) is used only for `GET /api/session` and `GET /api/devices`; a resolved
session and device list are reused for 10 seconds (keyed by the `JSESSIONID` value only). Writes (reset, PATCH,
DELETE) always re-check the session and device access fresh, so revocations apply at once. `/odometer-api/health` is for the container healthcheck and is
answered 404 by nginx (it only matches the exact path, never a trailing slash).

### GET /meter/:deviceId

```json
{
  "deviceId": 1,
  "baselineKm": 100,
  "baselineSource": "device",
  "baselineAt": "2026-03-10T14:00:00.000Z",
  "canReset": true,
  "currentKm": 112.346,
  "currentSource": "device",
  "positionAt": "2026-03-10T14:55:00.000Z",
  "partialKm": 12.346,
  "sourceMismatch": false,
  "clamped": false,
  "todayKm": 7.123,
  "liveError": null
}
```

- `partialKm` = current minus baseline, rounded to 3 decimals and clamped at 0 (`clamped: true` when it was
  negative). It is `null` when the odometer source differs from the baseline's (`sourceMismatch: true`) or when
  there is no reading.
- The current reading is the device `odometer` attribute when the position has one (`currentSource: "device"`),
  otherwise Traccar's `totalDistance` (`"gps"`). If the Traccar device has the attribute `report.ignoreOdometer`
  set to `true` (device level only, not group or server), the odometer is ignored and `totalDistance` is used, the
  same flag Traccar's own reports honor. The flag is read with `GET /api/devices?id=` and cached for 5 minutes per
  device (concurrent reads share one request). If a refresh fails, the last known value keeps being served (even
  expired) and the next read retries; with no known value yet the meter answers `traccar_unavailable` or
  `technical_token_no_access` rather than guessing. A device Traccar does not list is an error, never "not ignored".
  Meters are not reset automatically: a baseline taken with the other source shows `sourceMismatch: true` until
  someone resets it.
- `todayKm` counts from local midnight (`ODOMETER_TZ`) until now. Current position and today are cached per device
  for 30 s.
- If Traccar or the token is unavailable the stored meter is still returned, with `currentKm`, `currentSource`,
  `positionAt`, `partialKm` and `todayKm` as `null` and `liveError` set to `traccar_unavailable`,
  `technical_token_missing`, `technical_token_no_access` (the device is not shared with the technical user) or
  `no_position`.
- A device never seen gets its baseline created on the first read (needs the technical token: otherwise 503).

### POST /meter/:deviceId/reset

Body `{ "expectedBaselineAt": "<baselineAt the client saw>", "note": "optional, max 500 after trim" }`.
`201 { "trip": <trip>, "meter": <meter as above, todayKm null> }`. A reset racing another one on the same baseline
gets 409 `stale_meter`. `trip.km` is rounded to 3 decimals; `0` with `clamped: true` if the odometer went
backwards; `null` with `sourceMismatch: true` if the source changed (no number is invented).

### GET /daily?deviceIds=1,2|all&from=YYYY-MM-DD&to=YYYY-MM-DD

```json
{
  "devices": [{ "id": 1, "name": "Truck 1" }, { "id": 2, "name": "Truck 2" }],
  "rows": [
    { "deviceId": 1, "date": "2026-03-01", "km": 12.5, "source": "summary" },
    { "deviceId": 2, "date": "2026-03-01", "km": 0, "source": "none" }
  ],
  "lastClosedDate": "2026-03-02"
}
```

Zero-filled: every visible device in scope x every date from `from` to `min(to, lastClosedDate)`; a missing row is
`{ "km": 0, "source": "none" }`. `lastClosedDate` is `null` (and `rows` empty) until the first day closes.

### GET /trips?deviceIds=...&from=...&to=...

```json
{
  "trips": [
    {
      "id": 4, "deviceId": 1,
      "startedAt": "2026-03-10T14:00:00.000Z", "endedAt": "2026-03-11T10:00:00.000Z",
      "km": 30.5, "source": "device", "sourceMismatch": false, "clamped": false,
      "userName": "Ana", "note": "ida", "canEdit": true
    }
  ]
}
```

Trips are listed by the local day their `endedAt` falls in, newest first; soft-deleted ones are excluded.

### PATCH /trips/:id and DELETE /trips/:id

PATCH takes exactly `{ "note": "text" | null }` and answers `200` with the trip. DELETE is a soft delete (`204`).
A trip on a device the user cannot see answers 404, like a missing trip.

`deviceIds=all` is refused with 400 `too_many_devices` when the user sees more than 500 devices; an explicit list takes
at most 200 ids.

Ranges: up to 31 days for several devices or `all`, 366 days for a single device.

### GET /idle?deviceIds=1,2|all&from=YYYY-MM-DD&to=YYYY-MM-DD

Idle (ralentí) episodes: stopped with the engine on. They exist only for devices of a Traccar group (or a subgroup of
one) whose attribute `ralentiMinutos` is set; cas-web sets it when an admin turns the control on for a group.

```json
{
  "devices": [{ "id": 476, "name": "N-8", "processedDays": 7 }],
  "episodes": [
    { "deviceId": 476, "startedAt": "2026-12-26T13:02:30.000Z", "endedAt": "2026-12-26T13:41:00.000Z",
      "durationMs": 2310000, "lat": -34.52, "lng": -58.76, "date": "2026-12-26" }
  ],
  "closedDays": 7,
  "lastClosedDate": "2026-12-26"
}
```

- Only closed days; today is never included. `processedDays < closedDays` means the history of that device is still
  being filled in (or its group does not have the control on).
- Same session, device and range checks as `/daily`.

### GET /idle/today/:deviceId

Idle episodes of the current local day so far, computed on demand from the day's positions with the same rules as the
closed days (nothing is stored). An episode in progress ends at the last position received. Reused for 2 minutes.

```json
{ "deviceId": 476, "date": "2026-12-27", "asOf": "2026-12-27T15:00:00.000Z",
  "episodes": [{ "startedAt": "2026-12-27T13:02:30.000Z", "endedAt": "2026-12-27T13:41:00.000Z", "durationMs": 2310000 }] }
```

How closed days are computed, in the nightly run after the km phase: for every device in an enabled group and every closed day of
the last 30 that is not stored yet, the scheduler reads `/api/reports/route` for that local day. An episode is a run of
positions with `ignition=true` and speed under 3 km/h, with no gap over 5 minutes. It ends at the first position that
is not idle, or at the last idle one after a gap or at the end of the day, and is kept if it lasts at least 1 minute.
An episode that crosses midnight is split into two days.

Traccar's own stops report cannot be used: Teltonika devices report `motion` from the accelerometer, and it stays
`true` while the engine idles, so idling never shows up as a stop. A failure in this phase is logged
(`odometer.idle.failed`) and retried the next night, and never marks the km run as failed. A device Traccar denies
is skipped (`odometer.idle.device_skipped`).

### Error codes

| Status | Example body | When |
|---|---|---|
| 400 | `{"error":"invalid_range"}` | `from`/`to` missing, not a real date, or `from` after `to` |
| 400 | `{"error":"range_too_large"}` | More than 31 days (fleet or several devices) or 366 (single device) |
| 400 | `{"error":"invalid_devices"}` | `deviceIds` missing, malformed or more than 200 ids |
| 400 | `{"error":"too_many_devices"}` | `deviceIds=all` and the user sees more than 500 devices |
| 400 | `{"error":"invalid_id"}` | Non-numeric device or trip id |
| 400 | `{"error":"invalid_body"}` | Bad JSON, missing `expectedBaselineAt`, or extra keys on PATCH |
| 400 | `{"error":"invalid_note"}` | Note not a string or over 500 characters after trim |
| 401 | `{"error":"unauthorized"}` | No cookie, or Traccar rejects the session |
| 403 | `{"error":"forbidden_origin"}` | Origin/Referer of a write does not match `ODOMETER_PUBLIC_URL` |
| 403 | `{"error":"forbidden_device"}` | A requested device is not visible to the user |
| 403 | `{"error":"readonly"}` | Write by a `readonly` or `deviceReadonly` user |
| 404 | `{"error":"not_found"}` | Unknown route, missing or hidden trip |
| 404 | `{"error":"no_meter"}` | Reset on a device whose meter does not exist yet (read it first) |
| 409 | `{"error":"stale_meter"}` | `expectedBaselineAt` is no longer the current baseline |
| 413 | `{"error":"body_too_large"}` | Body over 8 KB |
| 415 | `{"error":"content_type"}` | POST/PATCH without `application/json` |
| 422 | `{"error":"no_position"}` | Reset on a device with no position |
| 422 | `{"error":"no_baseline"}` | Reset before the meter has a baseline (read it first) |
| 503 | `{"error":"technical_token_missing"}` | Token not configured and Traccar is needed |
| 503 | `{"error":"technical_token_no_access"}` | The technical Traccar user cannot see the device (not shared with it); fix the sharing in Traccar |
| 503 | `{"error":"traccar_unavailable"}` | Traccar unreachable or failing; nothing was changed |
