# cas-odometer

Daily km snapshots per device and a shared trip meter ("Parcial" with "Poner a cero") for the CAS platform.
It only ever sends `GET` requests to Traccar. Internal service: no published port, nginx proxies `/odometer-api/`.

## Provision (once, by an operator)

1. In Traccar create a dedicated technical user:
   - NOT an administrator, with the `readonly` flag set.
   - Linked to ALL devices (directly or through a group/manager scope).
   - Time zone preference `America/Argentina/Buenos_Aires`.
   - Generate an API token for it (user settings, "Token").
2. Create `cas-odometer/.env` (never commit it) with the variables below.
3. Every time a new device is added to Traccar, link it to the technical user too. Otherwise the
   service cannot see it: it gets no daily km and no meter baseline.

## Environment variables

| Variable | Default | Notes |
|---|---|---|
| `ODOMETER_TRACCAR_TOKEN` | (empty) | Bearer token of the technical user. Empty: scheduled jobs and anything needing Traccar are disabled, stored data is still served |
| `ODOMETER_PUBLIC_URL` | `https://gps.castecnologia.com.ar` | Browser writes must come from this origin (CSRF). Set in compose |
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

| Route | Notes |
|---|---|
| `GET /meter/:deviceId` | `{deviceId, baselineKm, baselineSource, baselineAt, canReset}` |
| `POST /meter/:deviceId/reset` | body `{expectedBaselineAt, note?}`; `201 {trip, meter}`, `409 stale_meter`, `422 no_position`, `503` |
| `GET /daily?deviceIds=1,2\|all&from=YYYY-MM-DD&to=YYYY-MM-DD` | `{rows, lastClosedDate}` |
| `GET /trips?deviceIds=...&from=...&to=...` | `{trips}` (soft-deleted trips excluded) |
| `PATCH /trips/:id` | body `{note}` |
| `DELETE /trips/:id` | soft delete, `204` |

Ranges: up to 31 days for several devices or `all`, 366 days for a single device. Errors are `{ "error": "<code>" }`.
