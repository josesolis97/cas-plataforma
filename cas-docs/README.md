# cas-docs

Documents, expiries and trips/remitos service behind `/docs-api`.

## Trips access (`casTrips`)

Every trip, remito, stop and remito-file route requires the Traccar user attribute `casTrips`.

- Enabled only by boolean `true` or a string that trims and lowercases to `"true"`. `"1"`, `"yes"`, `false`, absent: disabled.
- No administrator bypass. Document and expiry routes are unaffected.
- Check order: known route, same-origin, session (401), `casTrips` (403 `trips_forbidden`), readonly (403 `readonly`), device visibility.
  The gate runs before any lookup, so a refused user cannot tell whether a trip, remito or device exists.
- The attribute is only read, never written.

### Staleness

The flag comes from the session user held in the session cache (default TTL 10 s). Granting or revoking it for READS takes
effect within one TTL. Mutations resolve the session fresh, so a revocation stops writes immediately.

## Temperature alerts

An optional worker watches OPEN trips that carry at least one cold-chain line (a remito line with both `tempMin` and
`tempMax`) and emails the unit's recipients when the temperature leaves the range, when the sensor goes silent, and when
it recovers. It only READS Traccar (GET `/api/devices` and GET `/api/positions`, with a bearer token); it never writes.
Without a token or complete SMTP settings it stays off, logs one `docs.alerts.disabled` line with the reason, and the
rest of the service behaves exactly as before.

Rules in short: an excursion must last 5 minutes of fix time before the first email; repeats every 30 minutes; no data
for 15 minutes sends a "sin datos" email; at most 10 alert emails per trip (only emails actually sent count, recoveries
never do); one recovery email only when an alert of that episode was sent. Closing or deleting a trip stops everything
silently.

### How to use it

Alerts need two things on the same unit: **who** gets the emails, set in Traccar, and **which range** applies, set on
the trip's remitos. The worker must be enabled first (see Configuration below).

1. **Recipients (Traccar, once per unit).** As an administrator, edit the unit in Traccar, open **Attributes** and add
   `alertEmails` with one or more addresses separated by commas, for example `ops@example.com, cold@example.com`.
   Save. See [Recipients](#recipients-the-alertemails-device-attribute) for the accepted format.
2. **Trip (CAS platform).** Go to **Viajes**, click **Abrir viaje** and pick that unit. Alerts only run while the
   trip is open.
3. **Range (CAS platform, per remito line).** In the trip, click **Agregar remito** and, on each product line that must
   stay cold, fill **both** **Temp. mín. °C** and **Temp. máx. °C**. A line with only one of them, or neither, never
   triggers alerts. Ranges can be edited while the trip is open; the next check uses the new values.
4. **Wait.** The worker checks every minute. The unit's temperature sensor (`temp1`) is compared with every cold-chain
   line of the trip; leaving any of their ranges counts as out of range.
5. **Close the trip** when the delivery ends. That stops the alerts; no email is sent for closing or deleting a trip.

**Emails sent.** The subject reads `[CAS] <event> - <unit> - Viaje #<id>`, and the body includes the unit, the trip,
the remitos, the affected lines and their ranges, the last temperature, and links to the unit and the trip.

| Event | When |
|---|---|
| `Temperatura fuera de rango` | The temperature has been out of range for 5 minutes. |
| `Temperatura fuera de rango (continúa)` | Every 30 minutes while it stays out of range. |
| `Sin datos de temperatura` | No valid reading for 15 minutes (sensor unplugged, unit offline, invalid values). |
| `Sin datos de temperatura (continúa)` | Every 30 minutes while there is still no data. |
| `Temperatura normalizada` | Back in range, only if an out-of-range alert was sent for that episode. |
| `Datos de temperatura restablecidos` | Valid readings are back, only if a no-data alert was sent for that episode. |

At most 10 alert emails are sent per trip; recovery emails do not count. Once the limit is reached, no more alerts are
sent for that trip, so open a new trip if the unit keeps traveling.

**Quick test.** On a unit that has a sensor and `alertEmails`, open a trip and add a remito line whose range the
current temperature already breaks (for example min 50, max 60). The first email should arrive about 5 minutes later.
Then close the trip, or fix the range to get the recovery email.

**Nothing arrives?** Check, in this order:
- The unit has `alertEmails` with a plain `name@domain.tld` address.
- The trip is open, and the line has both min and max.
- The unit is visible to the technical Traccar user (see below).
- The logs: `docker logs cas-docs | grep alert` shows `docs.alerts.enabled`, `docs.alert.sent`, `docs.alert.no_recipients` or `docs.alert.send_failed`.

### Configuration

Set these in `cas-docs/.env` (gitignored; `.env.example` lists the names). The file is optional: compose loads it with
`required: false`, and `environment:` entries in `docker-compose.server.yml` win over it.

| Variable | Default | Meaning |
|---|---|---|
| `DOCS_TRACCAR_TOKEN` | empty | Bearer token of the technical Traccar user. Empty: alerts off. Sent only in the `Authorization` header. |
| `DOCS_SMTP_HOST` | empty | SMTP server. Empty: alerts off. |
| `DOCS_SMTP_PORT` | `587` | 587 and others use STARTTLS (required); 465 uses implicit TLS. |
| `DOCS_SMTP_USER` | empty | SMTP user. Empty: alerts off. |
| `DOCS_SMTP_PASSWORD` | empty | SMTP password. Empty: alerts off. |
| `DOCS_SMTP_FROM` | empty | Sender address. Empty: alerts off. |
| `DOCS_ALERT_POLL_MS` | `60000` | Poll interval; values under `15000` are raised to `15000`. |

Links in the emails use `DOCS_PUBLIC_URL`; times use `DOCS_TZ`. Missing or invalid values disable the worker; they never
stop the service from starting. Logs carry ids, counts and codes only, never addresses, the token or SMTP values.

### Recipients: the `alertEmails` device attribute

Recipients come from the Traccar device attribute `alertEmails`, a string with addresses separated by `,` or `;`:

    alertEmails = ops@example.com, cold-chain@example.com

Addresses are trimmed, lowercased and deduplicated; entries that are not a plain `local@domain.tld` address (display
names, quotes, angle brackets, line breaks) are dropped, and at most 10 are kept. A unit with no valid address sends
nothing and counts nothing; the worker logs `docs.alert.no_recipients` with the number of invalid entries only. Edit the
attribute in the Traccar UI (device, attributes); this service never writes it.

### Technical Traccar user and token

Use a **non-administrator**, **read-only** Traccar user. Production reuses the cas-odometer technical user, with its
own token. With a non-administrator, `all=true` returns only the devices linked to that user, so the worker only watches
those units. **Link every unit that carries cold-chain loads to that user**, otherwise its trips never alert. Avoid an
administrator: `readonly` may not restrict administrators, so a leaked token could have full control.

Generate a token for that user in Traccar (Account, Token, or `POST /api/session/token` while logged in as that user)
and put it in `DOCS_TRACCAR_TOKEN`. A rejected token (401/403) makes the worker retry only every 15 minutes and log
`docs.alerts.cycle.failed` with `kind: auth`.

### Enabling and rollback

Enable: fill the variables in `cas-docs/.env`, then redeploy only this service
(`docker compose -f docker-compose.server.yml up -d --no-deps --force-recreate docs`) and look for the
`docs.alerts.enabled` log line. Each line in `.env` must be `NAME=value`, with no spaces around `=` and no `export`
prefix. Wrap a value that contains `$` in single quotes.

Rollback, fastest first:

1. Empty or remove `DOCS_TRACCAR_TOKEN` (or any `DOCS_SMTP_*` value) in `cas-docs/.env` and restart `docs`: the worker is off.
2. Revert the change and redeploy. The two alert tables (`trip_alert_state`, `trip_alert_outbox`) stay in the database and
   are ignored by older versions; to also undo the migration marker run `PRAGMA user_version = 3` on the database.

An email in flight when the service is stopped can be sent again after the restart (delivery is at-least-once).
