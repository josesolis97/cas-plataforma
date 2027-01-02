# Runbook: Traccar 6.16 → 6.17, PostgreSQL 16 → 17, TimescaleDB 2.15.3 → 2.31.0 (host `geo`)

Path **A (dump + restore)**, rehearsed end to end on `vmi3651989` on 2026-11-15.

| | Before | After |
|---|---|---|
| Traccar | `traccar/traccar:6.16.0` | `traccar/traccar:6.17.0` |
| DB image | `timescale/timescaledb:2.15.3-pg16` | `timescale/timescaledb:2.31.0-pg17` |
| Data dir | `/opt/traccar-prod/db` | `/opt/traccar-prod/db17` (old dir kept for rollback) |

**Executed on geo on 2026-11-15. Real downtime: ~45 min** (GPS ingestion stopped 09:01:45 → 09:46:23). The rehearsal estimate was ~20 min; geo's disk is much slower than vmi's (see the timing table below). Use the geo column to plan any future run.

> Every step that touches production needs an explicit OK before running it.
> Run everything from **one shell session**: later steps reuse variables (`W`, `Q`, `S`, `G`, `PW`) defined earlier. If the session is lost, re-run step 0.2, the `S=`/`G=` lines of 0.3 and the `PW=` line of step 5.
> Paste commands **one line at a time**: long pasted lines get wrapped by the terminal and break `\` continuations and `>` redirections (this happened several times in the rehearsal).

---

## Timings: rehearsal (vmi) vs real (geo)

vmi ran with the same CPU/RAM limits as geo (6 vCPU / 31 GiB), but CPU/RAM limits do not model disk speed. On geo, I/O-bound steps took 1.5x–5x longer.

| Step | vmi rehearsal | **geo real** | Notes |
|---|---|---|---|
| Stop monitor + Traccar + DB | — | 29 s | clean stop, DB `Exited (0)` |
| Snapshot of 16 GB pgdata (`cp -a`) | 1 min 40 s | **8 min 15 s** | |
| Start 2.31.0-pg16 + `ALTER EXTENSION` (both DBs) | ~6 s | **20 s** | `WARNING: job history configuration modified` is informational; image also bumps PG 16.3 → 16.15 |
| Init temporary PG17 container | — | ~30 s | first `pg_isready` says `rejecting connections` during the post-initdb restart; wait for it |
| `pg_dump -Fc` with PG17 binaries against PG16 | 6 min 32 s | **9 min 27 s** | `circular foreign-key constraints ... continuous_agg` warning is benign for a full dump |
| `pg_restore` into 2.31.0-pg17 | 8 min 35 s | **20 min 56 s** | 0 errors; ~11 min of COPY, then index builds (the 91 `tc_positions` chunk indexes are the slow part, ~24 s each; the 587 `tc_events` ones take seconds) |
| `ANALYZE` | 48 s | **1 min 47 s** | |
| Settings + compose switch + checks | — | ~2 min | |
| Traccar 6.17 start + Liquibase | 12 s | **16 s** | only `changelog-6.17.0` |
| **Total downtime** | ~17 min (est.) | **~45 min** | |

After Traccar came back, 59 devices had reported within 40 s and 69 within 1 min.

**To shorten a future run on geo:** take the pgdata snapshot (step 3) before stopping Traccar only if a filesystem-level snapshot is available; otherwise accept the 8 min. The biggest win would be a parallel restore (`pg_restore -j`), which was **not** rehearsed and must be tested before use.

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

## Gotchas learned on geo

6. The `jose` user has **no passwordless sudo** on geo, and `/opt/traccar-prod` is owned by root. Create `upgrade/` and `chown` it to `jose` before starting (step 0.2).
7. The pgdata snapshot (step 3) does not need sudo: run `cp` inside a throwaway container that already exists locally (see step 3).
8. `.env` (`TRACCAR_VERSION`) has to be edited by a human from a root shell. In a root shell `! cmd` is bash negation, not "run in this session", and root has no `sd`/`rg` in its PATH: use `sed` / `grep` there.
9. `tracker-server.log` keeps pre-upgrade lines. When checking errors after step 9, filter by time (`awk '$2>="HH:MM"'`). The `Gl200TextProtocolDecoder:841 NumberFormatException` and `Geolocation network error - HTTP 404` warnings were already present on 6.16.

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
CP="docker run --rm --entrypoint cp -v /opt/traccar-prod:/x timescale/timescaledb:2.15.3-pg16"
time $CP -a /x/db /x/db-pre-upgrade-2.15.3
```
Runs as root inside the container, so no sudo is needed. Took 8 min 15 s on geo.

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
For each line that differs and matters, apply it. On geo (2026-11-15) the new `timescaledb-tune` already matched `autovacuum_max_workers`, `autovacuum_naptime` and `max_locks_per_transaction`; only these needed fixing:
```bash
$Q17 -c "ALTER SYSTEM SET log_min_duration_statement = '1s';"
$Q17 -c "ALTER SYSTEM SET work_mem = '13641kB';"
```
`work_mem` came out as 42 MB from the new tune; it was set back to 13 MB to keep memory use unchanged with 100 connections. New defaults `jit=off` and `default_toast_compression=lz4` were accepted. Settings that need a restart take effect in step 8. Ignore `timescaledb.last_tuned*` lines.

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

Set `TRACCAR_VERSION=6.17.0` in `/opt/traccar-prod/.env`, by hand from a root shell:
```bash
sed -i 's/^TRACCAR_VERSION=.*/TRACCAR_VERSION=6.17.0/' /opt/traccar-prod/.env
grep '^TRACCAR_VERSION' /opt/traccar-prod/.env
```
Then:
```bash
docker compose up -d traccar
T=$(date +%H:%M)
docker exec traccar-app sh -c "awk '\$2>=\"$T\"' /opt/traccar/logs/tracker-server.log | grep -iE 'error|exception'"
$Q -c "select id from databasechangelog order by orderexecuted desc limit 1;"
docker exec traccar-app sh -c "awk 'NR>1 && \$4==\"0A\"{print \$2}' /proc/net/tcp6 | cut -d: -f2 | sort -u | wc -l"
```
Set `T` right **before** `docker compose up -d traccar` so only post-start lines are checked. Expected: no new errors besides the pre-existing GL200 / Geolocation 404 warnings, `changelog-6.17.0`, ~246 listening ports.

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

---

## Web frontend (geo.castecnologia.com.ar) — 6.16 → 6.17

Deployed on geo on 2026-11-15 (~10:35), after the server upgrade.

- Source: fork `/home/jose/traccar-web-dev`, branch `feat/upstream-6.17` (merge commit `034623c1`, upstream traccar-web v6.17.0 merged into the fork's 14 customization commits). Built by the `geo-web` service in `/opt/traccar-prod/docker-compose.yml`.
- Running image: `traccar-prod-geo-web:latest` = `5c9190118fe3` (same build that was tested on `100.104.63.7:8093`).
- Previous image kept for rollback: `traccar-prod-geo-web:pre-6.17` = `a9b36b9364e9`.

### Rollback (web only, ~seconds of downtime)

```bash
docker tag traccar-prod-geo-web:pre-6.17 traccar-prod-geo-web:latest
cd /opt/traccar-prod
docker compose up -d --no-deps geo-web
```

Do **not** run `docker compose build geo-web` after rolling back: it would rebuild from whatever branch is checked out in `traccar-web-dev`. To make the rollback permanent, check out `master` there first.

The 6.16 web works against the 6.17 server (API change is additive), so a web rollback does not require a server rollback.

### Smoke test from geo

`curl https://geo.castecnologia.com.ar` from geo itself hangs (the domain resolves to the public IP and there is no hairpin NAT). Go through the local reverse proxy instead:

```bash
R="--resolve geo.castecnologia.com.ar:443:127.0.0.1"
curl -sk -m 10 $R -o /dev/null -w '%{http_code}\n' https://geo.castecnologia.com.ar/
curl -sk -m 10 $R https://geo.castecnologia.com.ar/api/server | grep -o '"version":"[^"]*"'
```
