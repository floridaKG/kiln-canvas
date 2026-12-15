#!/usr/bin/env bash
# The judge's spine, end to end, against the one-process build.
#
# Boots scripts/serve-production.sh on a free port with a fresh database, seeds the demo
# room through the authority's own routes, takes the judge link the seeder printed, and
# drives that link in two real Chromium browsers (board renders, the second browser joins
# on the same link, a pin comment lands in both, zero console errors).
#
#   ./apps/server/scripts/prove-one-process.sh            # port 8913
#   PORT=8920 ./apps/server/scripts/prove-one-process.sh
#
# Requirements: Node 26, pnpm 10, and a Chromium for playwright-core
# (PLAYWRIGHT_BROWSERS_PATH, default $HOME/.cache/ms-playwright).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/../../.." && pwd)"
cd "$root"

PORT="${PORT:-8913}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/kiln-one-process-XXXXXX")"
export KILN_DB="$WORK/kiln.sqlite"
export KILN_DEMO_STATE="$WORK/demo-room.json"
export KILN_AUTHORITY_URL="http://127.0.0.1:$PORT"
export KILN_DEMO_WEB="$KILN_AUTHORITY_URL"
# A judge has to be able to DO something: pin a comment. Approval stays with a card's
# owner, so a member link cannot promote anyone's work.
export KILN_DEMO_JUDGE_ROLE="${KILN_DEMO_JUDGE_ROLE:-member}"
export KILN_DEMO_JUDGE_USES="${KILN_DEMO_JUDGE_USES:-10}"
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$HOME/.cache/ms-playwright}"

echo "[proof] booting the one-process build on :$PORT (database $KILN_DB)"
PORT="$PORT" KILN_DB="$KILN_DB" HOST=127.0.0.1 "$root/scripts/serve-production.sh" \
  > "$WORK/server.log" 2>&1 &
SRV=$!
trap 'kill "$SRV" 2>/dev/null || true' EXIT

for _ in $(seq 1 120); do
  if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then break; fi
  sleep 1
done
if ! curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then
  echo "[proof] the authority never answered on :$PORT" >&2
  tail -20 "$WORK/server.log" >&2
  exit 1
fi
echo "[proof] authority + canvas answering on :$PORT"

pnpm --filter @kiln/server seed:demo > "$WORK/seed.log" 2>&1 || {
  echo "[proof] the demo seeder failed" >&2
  tail -20 "$WORK/seed.log" >&2
  exit 1
}
LINK="$(grep -A1 'judge link' "$WORK/seed.log" | tail -1 | tr -d '[:space:]')"
if [ -z "$LINK" ]; then
  echo "[proof] the seeder printed no judge link" >&2
  cat "$WORK/seed.log" >&2
  exit 1
fi
echo "[proof] judge link: $LINK"

set +e
KILN_JUDGE_LINK="$LINK" node "$root/apps/server/scripts/prove-one-process.ts"
status=$?
set -e
echo "[proof] exit=$status port=$PORT workdir=$WORK"
exit "$status"
