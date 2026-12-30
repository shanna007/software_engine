#!/usr/bin/env sh
# P2.T14 FR-16 one-click resilient launcher for POSIX hosts.
# Usage:  DB_PATH=./data/app.db src/ops/deploy/start.sh
# The supervisor restarts src/web/server.mjs automatically after a crash
# and waits for /healthz + /readyz before reporting the deployment ready.
set -eu
if [ -z "${DB_PATH:-}" ]; then
  echo "DB_PATH is required, e.g. DB_PATH=./data/app.db $0" >&2
  exit 1
fi
cd "$(dirname "$0")/../../.."
exec node src/ops/start.mjs "$@"
