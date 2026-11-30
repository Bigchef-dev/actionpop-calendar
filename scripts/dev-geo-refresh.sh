#!/usr/bin/env bash
# Loads the geographic reference (communes, EPCI, postal codes, constituencies) into the
# database that runs on the VPS, through an SSH tunnel.
#
# Postgres lives on the stack's private Docker network and is not published, so a local
# refresh cannot reach it directly. This script reads the container's private address on the
# VPS, opens the same forward as scripts/dev-workers.sh, and points the refresh at
# 127.0.0.1:<local port> using the credentials of the local DATABASE_URL.
#
#   pnpm dev:geo-refresh                 # load the reference (schema must be up to date)
#   pnpm dev:geo-refresh --check         # only report the remote migration state
#   pnpm dev:geo-refresh --migrate       # apply pending migrations, then refresh
#   VPS_HOST=… VPS_USER=… pnpm dev:geo-refresh
#
# Ctrl-C closes the tunnel. The refresh only activates a version once every source has been
# staged and validated; a rejected dataset leaves the previous active version in place.
set -euo pipefail

usage() {
  local status=${1:-2}
  cat >&2 <<'USAGE'
usage: dev-geo-refresh.sh [options]

  --migrate      apply pending Prisma migrations on the remote database before refreshing
  --check        only report the remote migration state, write nothing
  -h, --help     show this help
USAGE
  exit "$status"
}

APPLY_MIGRATIONS=0
CHECK_ONLY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --migrate) APPLY_MIGRATIONS=1; CHECK_ONLY=0 ;;
    --check) CHECK_ONLY=1 ;;
    -h | --help) usage 0 ;;
    *) printf 'unknown option: %s\n' "$1" >&2; usage 2 ;;
  esac
  shift
done

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(dirname -- "$SCRIPT_DIR")
cd "$REPO_ROOT"

VPS_HOST=${VPS_HOST:-aaronlem.ovh}
VPS_USER=${VPS_USER:-debian}
SSH_TARGET="$VPS_USER@$VPS_HOST"
PG_LOCAL_PORT=${PG_LOCAL_PORT:-5432}
PG_CONTAINER=${PG_CONTAINER:-actionpop-postgres-1}
LOG_LEVEL=${LOG_LEVEL:-info}

# Prints the address of the container on the stack's project-private network. The inspect
# format renders every network as `name=address`, which keeps the parsing independent of
# Docker's map ordering and of the extra networks a container may join.
remote_private_ip() {
  local container=$1 output ip
  output=$(ssh "$SSH_TARGET" \
    "docker inspect '$container' --format '{{range \$k,\$v := .NetworkSettings.Networks}}{{\$k}}={{\$v.IPAddress}} {{end}}'")
  ip=$(printf '%s' "$output" | tr ' ' '\n' | awk -F= '$1 ~ /_private$/ && $2 != "" { print $2; exit }')
  if [[ -z $ip ]]; then
    ip=$(printf '%s' "$output" | tr ' ' '\n' | awk -F= '$2 != "" { print $2; exit }')
  fi
  [[ -n $ip ]] || {
    printf 'could not read a private address for %s on %s\n' "$container" "$SSH_TARGET" >&2
    return 1
  }
  printf '%s' "$ip"
}

tunnel_pid=''

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n $tunnel_pid ]] && kill -0 "$tunnel_pid" 2>/dev/null; then
    kill "$tunnel_pid" 2>/dev/null || true
    wait "$tunnel_pid" 2>/dev/null || true
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

if [[ ! -f .env && ! -f .env.local ]]; then
  printf 'no .env or .env.local found; DATABASE_URL is required\n' >&2
  exit 1
fi

# The credentials stay local: only the host and port are rewritten to the tunnel.
if [[ -z ${DATABASE_URL:-} ]]; then
  set -a
  # shellcheck disable=SC1091
  [[ -f .env ]] && . ./.env
  [[ -f .env.local ]] && . ./.env.local
  set +a
fi
[[ -n ${DATABASE_URL:-} ]] || {
  printf 'DATABASE_URL is missing from .env or .env.local\n' >&2
  exit 1
}

pg_ip=$(remote_private_ip "$PG_CONTAINER")

printf 'Tunnel %s: localhost:%s -> %s:5432 (%s)\n' "$VPS_HOST" "$PG_LOCAL_PORT" "$pg_ip" "$PG_CONTAINER"
ssh -N \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 \
  -o ServerAliveCountMax=3 \
  -L "$PG_LOCAL_PORT:$pg_ip:5432" \
  "$SSH_TARGET" &
tunnel_pid=$!

# The forward binds before the tunnel is usable; a forward that cannot bind makes ssh exit
# immediately (`ExitOnForwardFailure`), so a dead tunnel is reported instead of a hanging run.
sleep 0.5
for attempt in $(seq 1 100); do
  if ! kill -0 "$tunnel_pid" 2>/dev/null; then
    printf 'SSH tunnel exited early: local port %s is already in use.\n' "$PG_LOCAL_PORT" >&2
    printf 'Stop the process using it (an existing tunnel, for example) and retry.\n' >&2
    exit 1
  fi
  if (exec 3<>/dev/tcp/127.0.0.1/"$PG_LOCAL_PORT") 2>/dev/null; then
    break
  fi
  [[ $attempt -lt 100 ]] || {
    printf 'SSH tunnel did not become ready\n' >&2
    exit 1
  }
  sleep 0.2
done

TUNNEL_DATABASE_URL=$(PG_LOCAL_PORT="$PG_LOCAL_PORT" node -e '
const url = new URL(process.env.DATABASE_URL);
url.hostname = "127.0.0.1";
url.port = process.env.PG_LOCAL_PORT;
process.stdout.write(url.toString());
')
export DATABASE_URL="$TUNNEL_DATABASE_URL"

printf 'Building @actionpop/core and @actionpop/worker…\n'
pnpm --filter @actionpop/core build >/dev/null
pnpm --filter @actionpop/worker build >/dev/null

printf 'Remote migration state:\n'
if ! status_output=$(node scripts/prisma.mjs migrate status 2>&1); then
  printf '%s\n' "$status_output"
  printf 'the remote database is not reachable through the tunnel\n' >&2
  exit 1
fi
printf '%s\n' "$status_output"

pending=0
if printf '%s' "$status_output" | grep -qi 'not yet been applied'; then pending=1; fi
# A failed migration is reported by Prisma with its own wording and also blocks new ones.
if printf '%s' "$status_output" | grep -qi 'failed migration'; then pending=1; fi

if [[ $CHECK_ONLY -eq 1 ]]; then
  printf '\nCheck only: no data was written.\n'
  exit 0
fi

if [[ $pending -eq 1 ]]; then
  if [[ $APPLY_MIGRATIONS -eq 0 ]]; then
    cat >&2 <<'NOTE'

The remote schema is not up to date. Resolve it first, then re-run:
  pnpm dev:geo-refresh --migrate     # applies pending migrations, then loads the reference
NOTE
    exit 2
  fi
  printf 'Applying pending migrations on the remote database…\n'
  node scripts/prisma.mjs migrate deploy
fi

printf 'Loading the geographic reference (communes, EPCI, postal codes, constituencies)…\n'
node scripts/geographic-refresh.mjs

printf 'Post-refresh audit:\n'
node scripts/schema-audit.mjs || true
