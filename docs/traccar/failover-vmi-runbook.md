# Traccar DB failover to vmi standby — runbook

Status: DRAFT, not yet rehearsed (see §6).

## 1. Scope

| Scenario | Covered | Notes |
|---|---|---|
| **A. geo DB lost, geo host alive** (pgdata/disk corruption, unrecoverable `traccar-db`) | YES | Promote vmi standby; geo `traccar-app` connects to it over Tailscale. |
| **B. geo host down** | NO (blocked) | GPS devices send to geo's fixed public IP (.30). A promoted vmi DB receives nothing until devices are migrated to a DNS name. See §7. |

The standby protects the **data** in both cases. It only gives **continuity** in scenario A.

## 2. Topology (as of 2026-11-16)

| Role | Host | Container | Image | Data | Listen |
|---|---|---|---|---|---|
| Primary | geo (100.104.63.7) | `traccar-db` | `timescale/timescaledb:2.31.0-pg17` | `/opt/traccar-prod/db17` | `100.104.63.7:5432` + compose net `database:5432` |
| Standby | vmi3651989 (100.75.116.22) | `traccar-db-replica` | same tag | `/opt/traccar-replica/pgdata` | `127.0.0.1:5433` |

- Async physical streaming, slot `vmi_standby`, role `replicator`.
- Primary caps retained WAL at `max_slot_wal_keep_size = 100GB`.
- `traccar-monitor` (`src/jobs/replication.js`) alerts on slot inactive ≥15 min, retained WAL ≥10 GB, slot missing.
- Consumers of the DB on geo: `traccar-app` (`DATABASE_URL=jdbc:postgresql://database:5432/traccar`) and `traccar-monitor` (`DB_HOST=database`, `DB_PORT=5432`).
- Physical replica ⇒ same roles and passwords as primary (`traccar`, `fleet_ro`, `replicator`).

## 3. Prerequisites (do ahead of time, each step needs explicit OK)

These are prep steps so the real failover is not improvised.

1. **Expose the standby on Tailscale.** Today it listens on `127.0.0.1:5433` only. Recreate the container with
   `-p 100.75.116.22:5433:5432` (same image, same pgdata, same `--restart unless-stopped`).
   Brief replica restart only — primary is unaffected; it resumes from the slot.
   Gotcha: in a fresh vmi shell, `echo "$IMG $D $P"` before `docker run` (empty `$IMG` once pulled `docker:latest`).
2. **pg_hba on the standby** (checked 2026-11-16): it already contains `host all all all scram-sha-256`
   (copied from geo by pg_basebackup), so `traccar` and `fleet_ro` can connect from any address with a password.
   No change is needed. Through docker-proxy, geo shows up as the vmi bridge gateway `172.17.0.1`.
   Note that the superuser is `traccar`; there is no `postgres` role, so always use `psql -U traccar`.
3. **Connectivity test from geo (read-only):**
   ```sh
   docker run --rm -it timescale/timescaledb:2.31.0-pg17 \
     psql "host=100.75.116.22 port=5433 dbname=traccar user=traccar" -c 'select pg_is_in_recovery(), now();'
   ```
   Expect `t`. Also note the round-trip time (`\timing` on a `select 1`): Traccar does one write per position,
   so cross-site latency directly limits ingestion throughput.
4. **Prepare the override file on geo** (not applied): `/opt/traccar-prod/docker-compose.failover.yml`
   ```yaml
   services:
     traccar-app:
       environment:
         DATABASE_URL: jdbc:postgresql://100.75.116.22:5433/traccar
     monitor:
       environment:
         DB_HOST: 100.75.116.22
         DB_PORT: 5433
   ```
   Verify the service names against `docker-compose.yml` before relying on it.

### 3.5 Status 2026-11-16

- §3.1 DONE: standby published on `100.75.116.22:5433` and `127.0.0.1:5433`. `pg_isready` from geo reports "accepting connections".
- §3.2 not needed (see above).
- **Latency warning:** geo↔vmi RTT is about **240 ms** (ping average). Traccar runs several statements per
  position, so pointing geo's `traccar-app` at the vmi DB may not keep up with ~300 devices.
  Alternative to evaluate in the rehearsal: run Traccar 6.17 **on vmi** next to the promoted DB, fed by
  geo's `raw-relay` (which already copies the live GPS feed to vmi). This keeps DB round-trips local.
- Prerequisite on both hosts: `net.ipv4.ip_nonlocal_bind=1` (`/etc/sysctl.d/90-nonlocal-bind.conf`).
  Containers that publish on a Tailscale IP otherwise fail to start when docker comes up before
  `tailscaled` after a reboot.

## 4. Decision criteria — when to fail over

Fail over ONLY if all are true:

- `traccar-db` on geo cannot be brought back (restart failed, pgdata/disk corrupt, restore from restic would take longer than acceptable).
- geo host itself is alive (otherwise scenario B, §7).
- The standby is healthy and recent: on vmi
  ```sql
  SELECT pg_is_in_recovery(), now() - pg_last_xact_replay_timestamp() AS lag;
  ```
  Lag of seconds is normal. Large lag ⇒ data since then is lost (async replication); decide consciously.

Failover is **one-way**: once promoted, vmi is the new primary. Going back = rebuilding geo as a standby (§8).

## 5. Procedure (scenario A)

Every write step needs explicit OK. Record timestamps for each step.

1. **Fence the old primary** (avoid split-brain — two writable DBs):
   ```sh
   cd /opt/traccar-prod
   docker compose stop monitor traccar-app database
   ```
   `traccar-db` must stay stopped until §8. Do not `compose up` the full stack from now on.
2. **Promote the standby** (on vmi):
   ```sh
   # No "postgres" role exists in this cluster: the superuser is "traccar".
   docker exec traccar-db-replica psql -U traccar -d traccar -c 'SELECT pg_promote();'
   docker exec traccar-db-replica psql -U traccar -d traccar -Atc 'SELECT pg_is_in_recovery();'   # expect f
   ```
3. **Sanity check on vmi:**
   ```sql
   SELECT count(*) FROM tc_devices;                          -- ~302
   SELECT max(lastupdate) FROM tc_devices;                   -- close to the outage time
   SELECT job_id, proc_name, scheduled FROM timescaledb_information.jobs;  -- retention job present
   ```
   Do NOT run `tc_positions WHERE servertime > ...` (full chunk scan).
4. **Start the app on geo against vmi** (no `database` dependency):
   ```sh
   cd /opt/traccar-prod
   docker compose -f docker-compose.yml -f docker-compose.failover.yml up -d --no-deps traccar-app monitor
   ```
5. **Verify:**
   - `tracker-server.log`: no DB errors, Liquibase reports no pending changesets.
   - `GET /api/server` → 200, version 6.17.0.
   - `tc_devices.lastupdate` advancing for most devices within 5–10 min.
   - Web geo.castecnologia.com.ar and cas-web load positions.
6. **Expected noise:** `traccar-monitor` replication alerts (slot gone / not in recovery). Silence or adjust
   `replication.js` until a new standby exists.
7. **Backups:** restic on geo backs up the geo DB. While vmi is primary, set up a dump of the vmi DB
   (or confirm vmi has its own backup) the same day.

## 6. Rehearsal (without touching the live standby)

1. On vmi, stop `traccar-db-replica` briefly and `cp -a` its pgdata to `/opt/traccar-replica/pgdata-drill`; start the replica again and confirm it resumes streaming.
2. In the copy, delete `standby.signal` and clear `primary_conninfo` / `primary_slot_name` in `postgresql.auto.conf` (so it does not compete for slot `vmi_standby`).
3. Start a throwaway container on the copy: same image, `-p 127.0.0.1:5434:5432`, no restart policy. It comes up as primary (equivalent to promote).
4. Run §5 step 3 checks and time them. Optionally start `traccar/traccar:6.17.0` against it on `127.0.0.1:8092` (DB env only, no notificators/forward), as in the upgrade rehearsal.
5. Measure geo→vmi RTT (§3.3) and estimate total failover time.
6. Tear down the drill container and delete `pgdata-drill`.
7. Update this runbook with real timings and flip Status to "rehearsed <date>".

## 7. Scenario B (geo host down) — blocked

Prerequisite: GPS devices point to a DNS name instead of the fixed IP .30 ([gps-devices-migrate-to-domain]).
Once that exists, scenario B becomes: promote vmi (§5.2–5.3) + run a full Traccar 6.17 on vmi with geo's config
+ repoint the DNS record (low TTL set in advance). `raw-relay` on geo (forward of the live GPS feed to vmi's public IP)
is the existing building block for the cutover.

Until then: in scenario B, keep the standby as-is (it is the most recent copy of the data) and restore geo.

## 8. Failback (after scenario A)

1. Repair geo storage. Keep the old `/opt/traccar-prod/db17` aside (do not start it).
2. Rebuild geo as a standby of vmi with `pg_basebackup -R` from vmi (new slot on vmi, `max_slot_wal_keep_size` capped there first).
3. In a planned window: fence vmi (stop writers), let geo catch up, promote geo, restart `traccar-app`/`monitor` with the normal compose file, rebuild vmi as standby (the original setup).
