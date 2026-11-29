#!/usr/bin/env bash
# Runs N workers against the VPS Postgres/Redis through an SSH tunnel.
#
# Postgres and Redis live on the stack's private Docker network and are not published, so a local
# worker cannot reach them directly. This script reads their private addresses on the VPS, opens
# the same two forwards as the manual README procedure, then starts one worker per health port.
#
#   pnpm dev:workers 3
#   VPS_HOST=… VPS_USER=… ./scripts/dev-workers.sh 2
#
# Ctrl-C closes the workers and the tunnel.
set -euo pipefail

usage() {
  printf 'usage: %s <worker-count>\n' "${0##*/}" >&2
  exit 2
}

[[ $# -eq 1 ]] || usage
WORKERS=$1
[[ $WORKERS =~ ^[1-9][0-9]*$ ]] || usage

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(dirname -- "$SCRIPT_DIR")
cd "$REPO_ROOT"

VPS_HOST=${VPS_HOST:-aaronlem.ovh}
VPS_USER=${VPS_USER:-debian}
SSH_TARGET="$VPS_USER@$VPS_HOST"
HEALTH_PORT_BASE=${WORKER_HEALTH_PORT_BASE:-8881}
# Defaults match the worker's local connection settings; override them to run beside an existing
# tunnel or a local database.
PG_LOCAL_PORT=${PG_LOCAL_PORT:-5432}
REDIS_LOCAL_PORT=${REDIS_LOCAL_PORT:-6379}
PG_CONTAINER=${PG_CONTAINER:-actionpop-postgres-1}
REDIS_CONTAINER=${REDIS_CONTAINER:-actionpop-redis-1}

# Prints the address of the container on the stack's project-private network. The inspect format
# renders every network as `name=address`, which keeps the parsing independent of Docker's
# unpredictable map ordering and of the extra networks a container may join.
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

pg_ip=$(remote_private_ip "$PG_CONTAINER")
redis_ip=$(remote_private_ip "$REDIS_CONTAINER")

tunnel_pid=''
worker_pids=()

# pnpm starts `tsx watch`, which is a child process: killing only pnpm leaves the watcher running.
# Walk the tree so Ctrl-C really stops every worker.
kill_tree() {
  local pid=$1 child
  for child in $(pgrep -P "$pid" 2>/dev/null); do
    kill_tree "$child"
  done
  kill "$pid" 2>/dev/null || true
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  local worker_pid
  if (( ${#worker_pids[@]} > 0 )); then
    for worker_pid in "${worker_pids[@]}"; do
      kill_tree "$worker_pid"
    done
    wait "${worker_pids[@]}" 2>/dev/null || true
  fi
  if [[ -n $tunnel_pid ]]; then
    kill_tree "$tunnel_pid"
    wait "$tunnel_pid" 2>/dev/null || true
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT TERM

printf 'Tunnel %s: localhost:%s -> %s:5432, localhost:%s -> %s:6379\n' \
  "$VPS_HOST" "$PG_LOCAL_PORT" "$pg_ip" "$REDIS_LOCAL_PORT" "$redis_ip"
ssh -N \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 \
  -o ServerAliveCountMax=3 \
  -L "$PG_LOCAL_PORT:$pg_ip:5432" \
  -L "$REDIS_LOCAL_PORT:$redis_ip:6379" \
  "$SSH_TARGET" &
tunnel_pid=$!

# Both forwards bind before the tunnel is usable; a forward that cannot bind makes ssh exit
# immediately (`ExitOnForwardFailure`), so a dead tunnel is reported instead of a hanging worker.
sleep 0.5
for attempt in $(seq 1 100); do
  if ! kill -0 "$tunnel_pid" 2>/dev/null; then
    printf 'SSH tunnel exited early: local port %s or %s is already in use.\n' \
      "$PG_LOCAL_PORT" "$REDIS_LOCAL_PORT" >&2
    printf 'Stop the process using it (an existing tunnel, for example) and retry.\n' >&2
    exit 1
  fi
  if (exec 3<>/dev/tcp/127.0.0.1/"$PG_LOCAL_PORT") 2>/dev/null &&
    (exec 3<>/dev/tcp/127.0.0.1/"$REDIS_LOCAL_PORT") 2>/dev/null; then
    break
  fi
  [[ $attempt -lt 100 ]] || {
    printf 'SSH tunnel did not become ready\n' >&2
    exit 1
  }
  sleep 0.2
done

for ((index = 1; index <= WORKERS; index++)); do
  port=$((HEALTH_PORT_BASE + index - 1))
  WORKER_HEALTH_PORT=$port pnpm --filter @actionpop/worker dev &
  worker_pids+=("$!")
  printf 'worker %d/%d -> WORKER_HEALTH_PORT=%d (pid %d)\n' "$index" "$WORKERS" "$port" "$!"
done

wait
