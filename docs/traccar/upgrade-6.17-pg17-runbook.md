# Runbook: Traccar 6.16 → 6.17, PostgreSQL 16 → 17, TimescaleDB 2.15.3 → 2.31.0 (host `geo`)

Path **A (dump + restore)**, rehearsed end to end on `vmi3651989` on 2026-11-15.

| | Before | After |
|---|---|---|
| Traccar | `traccar/traccar:6.16.0` | `traccar/traccar:6.17.0` |
| DB image | `timescale/timescaledb:2.15.3-pg16` | `timescale/timescaledb:2.31.0-pg17` |
| Data dir | `/opt/traccar-prod/db` | `/opt/traccar-prod/db17` (old dir kept for rollback) |

**Estimated downtime: ~20 min** (GPS ingestion stopped from step 2 to step 9).

> Every step that touches production needs an explicit OK before running it.
> Run everything from **one shell session**: later steps reuse variables (`W`, `Q`, `S`, `G`, `PW`) defined earlier. If the session is lost, re-run step 0.2, the `S=`/`G=` lines of 0.3 and the `PW=` line of step 5.
> Paste commands **one line at a time**: long pasted lines get wrapped by the terminal and break `\` continuations and `>` redirections (this happened several times in the rehearsal).

---

## Rehearsal timings (vmi, 6 vCPU / 31 GiB limits, same as geo)

| Step | Time | Notes |
|---|---|---|
| Snapshot of 15 GB pgdata (`cp -a`) | 1 min 40 s | |
| `ALTER EXTENSION timescaledb UPDATE` (2.15.3 → 2.31.0, PG16) | ~3 s per DB | `WARNING: job history configuration modified` is informational |
| `pg_dump -Fc` with PG17 binaries against PG16 | 6 min 32 s | `circular foreign-key constraints ... continuous_agg` warning is benign for a full dump |
| `pg_restore` into 2.31.0-pg17 | 8 min 35 s | 0 errors |
| `ANALYZE` | 48 s | |
| Traccar 6.17 start + Liquibase | 12 s | only `changelog-6.17.0`, `Rows affected: 0` |

## What changes in 6.17 (verified)

- **Liquibase `changelog-6.17.0`**: creates `tc_protocols` (protocol, port, transport) and deletes reciprocal duplicates in `tc_device_device`. No change to `tc_positions` / `tc_devices`, so `traccar-monitor` direct queries are unaffected.
- **Empty `tc_protocols` does not change listeners**: 6.16 on geo listens on 245 IPv6 ports, 6.17 rehearsal on 246 (one new protocol).
- **OpenAPI 6.16 → 6.17**: only adds `business` (boolean) to the trip report schema. Non-breaking for `cas-web`, `fleet-api`, `sistemas-traccar-web`.

## Gotchas learned in the rehearsal

1. A `-Fc` dump has **no roles**. Restore roles with `pg_dumpall --roles-only` **before** `pg_restore`, or every `GRANT ... TO fleet_ro` fails (272 errors in the first rehearsal).
2. Traccar errors are in `/opt/traccar/logs/tracker-server.log`, **not** in `docker logs`.
3. Listening ports must be counted from `/proc/net/tcp6` (Java binds dual-stack); `/proc/net/tcp` shows only 1.
4. A new pgdata does **not** inherit custom settings from the old one (see step 0.3 and step 7).
5. The TimescaleDB version in the dump must match the restore target. That is why the extension is updated on PG16 **before** dumping.

---

## Step 0 — Pre-flight (no downtime, read-only)

Pick a window outside 02:00–04:30 (`backup.sh` runs at 02:00, `geo-backup.sh` at 03:30).

0.1 Pull images in advance:
```bash
docker pull timescale/timescaledb:2.31.0-pg16
docker pull timescale/timescaledb:2.31.0-pg17
docker pull traccar/traccar:6.17.0
```

0.2 Work dir and variables:
```bash
W=/opt/traccar-prod/upgrade
sudo mkdir -p $W
Q="docker exec traccar-db psql -U traccar -d traccar -XAt"
```

0.3 Save baseline (settings, grants, counts) to compare later:
```bash
S="select name||'='||setting from pg_settings where source not in ('default','override','client','session') order by 1;"
$Q -c "$S" | sudo tee $W/settings-before.txt
G="select table_name||':'||privilege_type from information_schema.role_table_grants where grantee='fleet_ro' and table_name like 'tc_%' order by 1;"
$Q -c "$G" | sudo tee $W/grants-before.txt
$Q -c "select count(*) from pg_tables where schemaname='public';" | sudo tee $W/counts-before.txt
$Q -c "select count(*) from tc_devices;" | sudo tee -a $W/counts-before.txt
```
Expected today: 51 tables, 302 devices; `fleet_ro` has SELECT on `tc_devices`, `tc_events`, `tc_geofences`, `tc_groups`, `tc_positions`, `tc_user_device`, `tc_user_group`, `tc_users`.

0.4 Back up the compose file:
```bash
sudo cp -a /opt/traccar-prod/docker-compose.yml $W/docker-compose.yml.before
```

---

## Step 1 — Mute alerts (no downtime yet)

`traccar-monitor` would send offline alerts (Telegram + email) for every device during the window.
```bash
docker stop traccar-monitor
```

## Step 2 — Stop ingestion  ⏱ downtime starts

```bash
cd /opt/traccar-prod
docker compose stop traccar
```

## Step 3 — Snapshot the old data dir (rollback point)

```bash
docker compose stop database
time sudo cp -a /opt/traccar-prod/db /opt/traccar-prod/db-pre-upgrade-2.15.3
```

## Step 4 — TimescaleDB 2.15.3 → 2.31.0 on PG16

Edit `docker-compose.yml`, service `database`:
```yaml
    image: timescale/timescaledb:2.31.0-pg16
```
```bash
docker compose up -d database
until docker exec traccar-db pg_isready -U traccar; do sleep 2; done
docker exec traccar-db psql -U traccar -d traccar -X -c 'ALTER EXTENSION timescaledb UPDATE;'
docker exec traccar-db psql -U traccar -d postgres -X -c 'ALTER EXTENSION timescaledb UPDATE;'
$Q -c "select extversion from pg_extension where extname='timescaledb';"
```
Expected: `2.31.0`.

## Step 5 — Temporary PG17 target

```bash
PW=$(docker exec traccar-db printenv POSTGRES_PASSWORD)
IMG17=timescale/timescaledb:2.31.0-pg17
VOL="-v /opt/traccar-prod/db17:/var/lib/postgresql/data -v $W:/work"
ENV="-e POSTGRES_USER=traccar -e POSTGRES_DB=traccar -e POSTGRES_PASSWORD=$PW"
ENV2="-e TIMESCALEDB_TELEMETRY=off -e TZ=America/Argentina/Buenos_Aires"
docker run -d --name traccar-db17 --network traccar-prod_traccar-net $VOL $ENV $ENV2 $IMG17
until docker exec traccar-db17 pg_isready -U traccar; do sleep 2; done
```
No ports published: nothing else can reach it.

## Step 6 — Dump (PG17 binaries) and restore

```bash
X17="docker exec -e PGPASSWORD=$PW traccar-db17"
time $X17 pg_dump -h traccar-db -U traccar -d traccar -Fc -f /work/traccar_2.31_pg16.dump
$X17 pg_dumpall -h traccar-db -U traccar --roles-only -f /work/roles.sql
docker exec traccar-db17 psql -U traccar -d postgres -X -f /work/roles.sql
```
Expected: one `ERROR: role "traccar" already exists`, rest OK.

```bash
P17="docker exec traccar-db17 psql -U traccar -d traccar -X"
LOG=$W/restore17.log
DUMP=/work/traccar_2.31_pg16.dump
$P17 -c "SELECT timescaledb_pre_restore();"
time docker exec traccar-db17 pg_restore -U traccar -d traccar -Fc --no-owner $DUMP > $LOG 2>&1
$P17 -c "SELECT timescaledb_post_restore();"
time $P17 -c "ANALYZE;"
wc -l $LOG
```
Expected: `restore17.log` empty (0 lines).

## Step 7 — Carry over custom settings

The new pgdata was tuned by `timescaledb-tune` at init; custom settings from the old cluster are not included. Compare:
```bash
Q17="docker exec traccar-db17 psql -U traccar -d traccar -XAt"
$Q17 -c "$S" | sudo tee $W/settings-after.txt
diff $W/settings-before.txt $W/settings-after.txt
```
For each line that differs and matters, apply it, for example (values from geo on 2026-11-15):
```bash
$Q17 -c "ALTER SYSTEM SET autovacuum_max_workers = 10;"
$Q17 -c "ALTER SYSTEM SET autovacuum_naptime = 10;"
$Q17 -c "ALTER SYSTEM SET max_locks_per_transaction = 512;"
$Q17 -c "ALTER SYSTEM SET log_min_duration_statement = '1s';"
```
Some of these need a restart; it happens in step 8. Ignore `timescaledb.last_tuned*` lines.

`pg_hba.conf`: the image default ends with `host all all all scram-sha-256`, same as the old cluster. Re-check with:
```bash
docker exec traccar-db17 sh -c 'grep -vE "^\s*(#|$)" /var/lib/postgresql/data/pg_hba.conf'
```

## Step 8 — Switch compose to PG17

```bash
docker stop traccar-db17 && docker rm traccar-db17
docker compose stop database
```
Edit `docker-compose.yml`, service `database`:
```yaml
    image: timescale/timescaledb:2.31.0-pg17
    volumes:
      - /opt/traccar-prod/db17:/var/lib/postgresql/data
      - /opt/traccar-prod/backups:/backups
```
```bash
docker compose up -d database
until docker exec traccar-db pg_isready -U traccar; do sleep 2; done
```

Checks:
```bash
$Q -c "select version();"
$Q -c "select extversion from pg_extension where extname='timescaledb';"
$Q -c "select count(*) from pg_tables where schemaname='public';"
$Q -c "select count(*) from tc_devices;"
$Q -c "select proc_name, config from timescaledb_information.jobs where job_id>=1000;"
$Q -c "$G" | diff $W/grants-before.txt -
$Q -c "$S" | diff $W/settings-before.txt -
```
Expected: PG 17.x, `2.31.0`, counts equal to `counts-before.txt`, retention job `drop_after 1 year`, **no diff** in `fleet_ro` grants, only the accepted differences in settings.

## Step 9 — Traccar 6.17  ⏱ downtime ends

Set `TRACCAR_VERSION=6.17.0` in `/opt/traccar-prod/.env` (edit by hand), then:
```bash
docker compose up -d traccar
docker exec traccar-app sh -c "grep -ciE 'error|exception' /opt/traccar/logs/tracker-server.log"
$Q -c "select id from databasechangelog order by orderexecuted desc limit 1;"
docker exec traccar-app sh -c "awk 'NR>1 && \$4==\"0A\"{print \$2}' /proc/net/tcp6 | cut -d: -f2 | sort -u | wc -l"
```
Expected: no new errors since start, `changelog-6.17.0`, ~246 listening ports.

Devices reconnecting (cheap query, do NOT filter `tc_positions` by `servertime`):
```bash
$Q -c "select count(*) from tc_devices where lastupdate > now() - interval '5 minutes';"
```
Expected: climbing towards the usual ~150 within 15 minutes.

## Step 10 — Re-enable dependants

```bash
docker start traccar-monitor
```
Check `cas-web`, `sistemas-traccar-web`, `fleet-api` and the monitor dashboard. `raw-relay` is not in front of `traccar-app` and needs nothing.

---

## Rollback

Positions received after step 9 are lost on rollback.

| Failure point | Action |
|---|---|
| Steps 4–8 | `docker rm -f traccar-db17`; compose `database` back to `2.31.0-pg16` with `/opt/traccar-prod/db`; `docker compose up -d database traccar`. Not rehearsed: Traccar 6.16 on TS 2.31/PG16 should work (Traccar does not use TimescaleDB APIs), but if it misbehaves use the next row. |
| Extension update itself broke | compose back to `2.15.3-pg16` with the snapshot `/opt/traccar-prod/db-pre-upgrade-2.15.3`. |
| After step 9 | `TRACCAR_VERSION=6.16.0` **and** DB back to `/opt/traccar-prod/db` (6.16 must not run on the 6.17-migrated schema). Restore `$W/docker-compose.yml.before` as reference. |

## After the upgrade

- Keep `/opt/traccar-prod/db` and `db-pre-upgrade-2.15.3` until the new cluster has been stable for a few days; delete only with explicit OK.
- Rebuild the streaming replica on vmi as **PG17 / TS 2.31.0**, same image tag.
- `RESTORE.md`: add "restore roles (`pg_dumpall --roles-only`) before `pg_restore`" and the measured restore time (~9–13 min for the `-Fc` dump).
- Remove the rehearsal containers on vmi (`traccar-rehearsal`, `traccar-rehearsal-17`, `traccar-app-rehearsal`) and their data dirs.
