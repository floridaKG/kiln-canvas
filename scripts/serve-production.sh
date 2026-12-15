#!/usr/bin/env bash
# The whole product in one process.
#
# The authority serves the built canvas (KILN_WEB_DIST), and the canvas calls its own
# origin, so there is one port, one Node process and one SQLite file. That is the
# deployment shape: a host only has to run this script and keep KILN_DB on a disk.
#
#   ./scripts/serve-production.sh                 # build, then serve on :8787
#   PORT=8080 KILN_DB=/data/kiln.sqlite ./scripts/serve-production.sh
#
# Requirements the host must satisfy: Node 26 (the authority runs TypeScript directly),
# pnpm 10, a writable directory for KILN_DB, and a proxy that passes WebSocket
# upgrades through (the room socket is the realtime transport; an HTTP-only proxy makes
# the canvas load and then never update).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"
cd "$root"

PORT="${PORT:-8787}"
HOST="${HOST:-0.0.0.0}"
KILN_DB="${KILN_DB:-$root/kiln.sqlite}"
KILN_WEB_DIST="${KILN_WEB_DIST:-$root/apps/web/dist}"

echo "[serve] installing from the lockfile"
pnpm install --frozen-lockfile

echo "[serve] building the protocol, the MCP server and the canvas"
pnpm build

if [ ! -f "$KILN_WEB_DIST/index.html" ]; then
  echo "[serve] no built canvas at $KILN_WEB_DIST: run pnpm --filter @kiln/web build" >&2
  exit 1
fi

echo "[serve] authority + canvas on http://$HOST:$PORT (database $KILN_DB)"
export PORT HOST KILN_DB KILN_WEB_DIST
exec node apps/server/src/main.ts
