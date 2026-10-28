# cas-wait

Site wait-time detection for the CAS platform. Read-only against Traccar: nothing in this service ever writes to it.

This directory currently holds the pure domain only (`src/{wkt,geo,sensor,machine,localdate}.ts`); the runtime lands in a later PR.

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
