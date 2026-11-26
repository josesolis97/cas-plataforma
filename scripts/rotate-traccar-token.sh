#!/usr/bin/env bash
# Rotate the Traccar service token of one CAS sidecar.
#
# Logs in to Traccar as the technical user and generates a new token with an expiry date. It checks the token with
# read-only calls, then replaces <PREFIX>_TRACCAR_TOKEN in that service's .env and recreates only that container.
#
# The password and the token are never printed, never stored in shell history, and never passed as command-line
# arguments, so they do not show up in `ps`.
#
# Usage: scripts/rotate-traccar-token.sh <docs|wait|odometer> [--expires YYYY-MM-DD] [--no-restart] [--yes]
#
# Run it on the server from the production checkout. Only the Traccar session is written to; nothing else in Traccar
# is changed.

set -Eeuo pipefail
umask 077

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly ROOT
readonly COMPOSE_FILE="$ROOT/docker-compose.server.yml"
readonly TRACCAR_URL="${TRACCAR_URL:-http://127.0.0.1:8082}"

usage() {
  sed -n 's/^# \{0,1\}//; 2,13p' "${BASH_SOURCE[0]}" >&2
  exit 2
}

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
info() { printf '%s\n' "$*" >&2; }

service="" expires="" restart=1 assume_yes=0
while (($#)); do
  case "$1" in
    docs | wait | odometer) service="$1" ;;
    --expires) expires="${2:-}"; shift ;;
    --no-restart) restart=0 ;;
    --yes) assume_yes=1 ;;
    -h | --help) usage ;;
    *) die "unknown argument: $1" ;;
  esac
  shift
done
[[ -n "$service" ]] || usage

case "$service" in
  docs) env_file="$ROOT/cas-docs/.env" key="DOCS_TRACCAR_TOKEN" ;;
  wait) env_file="$ROOT/cas-wait/.env" key="WAIT_TRACCAR_TOKEN" ;;
  odometer) env_file="$ROOT/cas-odometer/.env" key="ODOMETER_TRACCAR_TOKEN" ;;
esac

if [[ -z "$expires" ]]; then
  expires="$(date -u -d '+1 year' +%F)"
fi
[[ "$expires" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || die "--expires must be YYYY-MM-DD"
date -u -d "$expires" >/dev/null 2>&1 || die "invalid date: $expires"
[[ "$(date -u -d "$expires" +%s)" -gt "$(date -u +%s)" ]] || die "--expires must be in the future"
readonly expiration="${expires}T00:00:00Z"

for bin in curl jq docker date; do
  command -v "$bin" >/dev/null || die "missing dependency: $bin"
done
[[ -f "$COMPOSE_FILE" ]] || die "compose file not found: $COMPOSE_FILE"

work="$(mktemp -d)"
cleanup() {
  if [[ -s "$work/jar" ]]; then
    curl -s -o /dev/null -b "$work/jar" -X DELETE "$TRACCAR_URL/api/session" || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT
trap 'die "interrupted"' INT TERM

# --- 1. Log in as the technical user -----------------------------------------------------------------------------
read -rp 'Technical Traccar user email: ' email
[[ -n "$email" ]] || die "email is required"
read -rsp 'Password: ' password
printf '\n' >&2
[[ -n "$password" ]] || die "password is required"

printf 'email=%s&password=' "$(jq -rn --arg v "$email" '$v|@uri')" >"$work/login"
jq -rn --arg v "$password" '$v|@uri' | tr -d '\n' >>"$work/login"
unset password

code="$(curl -s -o /dev/null -w '%{http_code}' -c "$work/jar" --data-binary @"$work/login" \
  -H 'Content-Type: application/x-www-form-urlencoded' "$TRACCAR_URL/api/session")"
rm -f "$work/login"
[[ "$code" == 200 ]] || die "login failed (HTTP $code)"
info "login ok"

# --- 2. Generate the token ---------------------------------------------------------------------------------------
code="$(curl -s -o "$work/token" -w '%{http_code}' -b "$work/jar" \
  --data-urlencode "expiration=$expiration" "$TRACCAR_URL/api/session/token")"
[[ "$code" == 200 && -s "$work/token" ]] || die "token generation failed (HTTP $code)"
token="$(<"$work/token")"
[[ "$token" =~ ^[A-Za-z0-9._~+/=-]+$ ]] || die "unexpected token format"
printf 'Authorization: Bearer %s\n' "$token" >"$work/auth"
info "token generated, expires $expiration"

# --- 3. Check it with read-only calls ----------------------------------------------------------------------------
count() {
  local path="$1" out="$work/count" code
  code="$(curl -s -o "$out" -w '%{http_code}' -H @"$work/auth" "$TRACCAR_URL$path")"
  [[ "$code" == 200 ]] || die "GET $path answered HTTP $code"
  jq length "$out"
}
devices="$(count '/api/devices?all=true')"
geofences="$(count '/api/geofences?all=true')"
info "the token sees $devices devices and $geofences geofences"
((devices > 0)) || die "the token sees no devices; link them to the technical user first"

if ((!assume_yes)); then
  read -rp "Write $key to ${env_file#"$ROOT"/} and recreate '$service'? [y/N] " answer
  [[ "$answer" == [yY] ]] || die "aborted, nothing was written (the new token stays valid in Traccar until it expires)"
fi

# --- 4. Replace the key in the .env atomically -------------------------------------------------------------------
tmp="$(mktemp "$(dirname "$env_file")/.env.XXXXXX")"
if [[ -f "$env_file" ]]; then
  backup="$env_file.bak-$(date +%Y%m%d-%H%M%S)"
  cp -p "$env_file" "$backup"
  chmod 600 "$backup"
  info "backup: ${backup#"$ROOT"/}"
  awk -v k="$key" 'index($0, k "=") != 1' "$env_file" >"$tmp"
fi
printf '%s=%s\n' "$key" "$token" >>"$tmp"
unset token
chmod 600 "$tmp"
mv -f "$tmp" "$env_file"
info "$key updated"

# --- 5. Recreate only that service -------------------------------------------------------------------------------
if ((restart)); then
  docker compose -f "$COMPOSE_FILE" up -d --no-deps --force-recreate "$service"
  info "recreated '$service'; check its logs"
else
  info "not restarted (--no-restart); run: docker compose -f docker-compose.server.yml up -d --no-deps --force-recreate $service"
fi
