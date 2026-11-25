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
