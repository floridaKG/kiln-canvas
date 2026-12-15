# Kiln Canvas — Build Log

Receipts only. One entry per landed ledger row: row id, lane, commit SHA, the exact command that proved it, and the result.

## W0 — repo and lanes live

- 2026-12-15T03:2xZ · L03 dispatched to lane `room` (protocol v1 schemas).
- 2026-12-15T03:20Z · lane `canvas` started L05 scaffold (apps/web spatial shell, WS client skeleton).
- 2026-12-15T03:20Z · lane `mcp` started L06 scaffold (apps/mcp-server, sponsor-bound token auth).

## Overseer decisions

- **D1 (2026-12-15)** Shared contract package is `@kiln/protocol` (owner, supersedes my earlier `@app/protocol`). All lanes import it; no lane copies schema shapes.
- **D2 (2026-12-15)** One MCP tool name surface, taken from `@kiln/protocol`: `read_room`, `read_object`, `read_selection`, `place_card_beside`, `propose_revision`, `request_review`, `read_outcome`, `kiln_pull_accepted`. No aliased duplicate tool set.
- **D3 (2026-12-15)** Boundary for the HTTP MCP transport: `apps/mcp-server` owns tool definitions, handlers and token auth and exports one handler factory; `apps/server` mounts that factory at `/mcp`. The room lane never re-implements tool logic, the mcp lane never opens its own room store.
- **D4 (2026-12-15)** Server storage is `node:sqlite` (built into Node 26). No ORM, no database dependency.
- **D5 (2026-12-15)** Lane commits its own branch; overseer merges to `main` and pushes. Lanes never touch `main`.

## L03 — protocol v1 (lane `room`) — DONE on `main`

- Commit `7ba0af1` · `@kiln/protocol` · 42 files (23 src, 18 test, pkg/tsconfig, root lockfile).
- `pnpm install` → up to date, exit 0.
- `pnpm --filter @kiln/protocol typecheck` → `tsc --noEmit`, zero diagnostics, exit 0.
- `pnpm --filter @kiln/protocol test` → vitest 17 files / 88 tests passed, exit 0.
- Domains locked: ids, primitives, scopes, identity/sponsors/scoped tokens, permissions (human-only
  approve/decline/restore/merge-approve refused before any scope read), rooms, cards (brief|prototype|tasks),
  privacy (private draft vs shared payload), revisions (frozen, chain-validated), branches, proposals
  (direct/forward-ripple/reverse-ripple), pin comments, causal edges (drives|revises|verifies|merges) with
  staleness, check suites/runs (5 check kinds), autoresearch loops/variants/trials, cherry-pick merges,
  review requests, decisions (baseRevisionId), typed 409 stale-base error, WS snapshot + seq deltas + intents,
  REST envelopes, MCP tool I/O contracts (8 tools).

## L03 integration fix — protocol ships built ESM (`main` `3674311`)

- Defect found by the mcp lane: `@kiln/protocol` exported `./src/index.ts` while its sources import
  each other with `.js` specifiers. Vitest transpiled it; plain node did not
  (`node -e "import('@kiln/protocol')"` → `ERR_MODULE_NOT_FOUND .../src/ids.js`).
- Fix: `tsconfig.build.json` emits `dist/` JS + `.d.ts`; `main`/`types`/`exports` point at `dist`;
  `scripts/verify-exports.mjs` runs in `pnpm build` and proves a real-node import plus a real
  `Room.parse`; root `typecheck`/`test` build the protocol first.
- `pnpm --filter @kiln/protocol build` → `@kiln/protocol plain-node import OK (138 exports)`.
- `pnpm typecheck` → exit 0 · `pnpm test` → 18 files / 90 tests passed · `ops/hygiene-check.sh` → PASS.

## L06 receipt — real MCP client over stdio (`main` `40963e8`)

- `pnpm --filter @kiln/mcp-server demo` → **SESSION OK**, 12/12 checks:
  `tools/list` returns exactly the 8 canonical tools; `read_room` (3 cards), `read_object`
  (2 framed comments), forged `</untrusted_comment>` defanged, cross-room token refused,
  argument-smuggled `sponsorId` refused, `propose_revision` open for human acceptance,
  stale base surfaced as 409, `request_review` pinned to `rev_proto1`, `read_outcome`
  returns loop/variants/trials, `kiln_pull_accepted` returns the export kit, and
  `approve_revision` does not exist.
- Upstream request log stayed inside `room_alpha1` for every call.
- Unit/integration gate: `pnpm test` 6 files / 55 tests PASS; `pnpm typecheck` exit 0.

## L04 receipt — room authority server (`main` `a9d8a07`)

- `pnpm typecheck` → exit 0 · `pnpm test` → 90 protocol + 63 mcp-server + **61 server** tests, exit 0.
- Live boot: `node apps/server/src/main.ts` → `[kiln] room authority on http://127.0.0.1:8791`;
  `GET /rooms/room_probe1/history` with `Bearer nope.nope` → **401** `unknown bearer token`.
- Governance proofs, named in `apps/server/test/`:
  `refuses approve, decline and restore for an agent holding every scope`,
  `refuses an agent decision on the socket with 403 even holding every scope`,
  `rejects an unknown bearer token with 401`, `rejects a token minted for another room with 403`,
  `refuses an outsider on the upgrade with 401 or 403`,
  `refuses a decision whose base revision was superseded with 409`,
  `marks a dependent prototype stale when the brief moves and refuses a stale approval`,
  `reopens the same database, recreates the schema idempotently`.
- `ops/hygiene-check.sh` PASS.

## L06b receipt — mountable MCP handler (`main` `2b76c16`)

- `createStreamableHttpHandler({ roomClient, verifier, path })` is exported for the host to mount;
  `@kiln/mcp-server` now has real `exports`/`types`/`bins` over `dist` and needs no `tsx` loader.
- `pnpm test` → 7 files / 63 tests PASS (adds `mount.test.ts`); stdio demo session 12/12 SESSION OK.
- Open seam: `apps/server` does not yet mount it at `/mcp` (tracked as L04b).

## L05 receipt — spatial studio canvas (`main` `ac463a7`)

- `pnpm typecheck` → exit 0 across 5 projects · `pnpm test` → **25 web** tests PASS
  (90 protocol + 25 web + 63 mcp-server + 61 server = 239 total).
- `pnpm --filter @kiln/web build` → `✓ built in 381ms`, exit 0.
- The board renders real `@kiln/protocol` values; `RoomTransport` carries
  `WsServerEvent`/`WsClientIntent` with exponential backoff and re-syncs from the server
  snapshot on every (re)connect. `VITE_ROOM_WS_URL` selects the real room socket
  (`ws://host/rooms/:id/ws?token=…`); without it the app uses a local two-tab hub.
- Two-browser realtime, refresh and reconnect recovery are asserted by the L07 exit gate.

## L04b receipt — `/mcp` mounted on the room authority (`main` `cf8368c`)

- `createKilnServer` mounts `createStreamableHttpHandler({ roomClient, verifier, path: '/mcp' })`
  with a verifier over the server's own scoped-token store — one authorization path, no tool logic
  duplicated (D3).
- Live probe by the Overseer on `:8792` (independent of the lane's test):
  - `POST /mcp` with no `Authorization` → **401** + `www-authenticate: Bearer realm="kiln"`, JSON-RPC
    error envelope `-32001`;
  - `Bearer bogus.token` → **401**;
  - with a real room token: `initialize` → **200** (SSE, protocolVersion 2025-06-18),
    `tools/list` → **200** with exactly `read_room, read_object, read_selection, place_card_beside,
    propose_revision, request_review, read_outcome, kiln_pull_accepted`.
- Server suite: 8 files / 66 tests PASS, including 5 real MCP exchanges and an agent asking for a
  human-only promotion act refused with no row written.

## Build fix — declarations instead of a double build (`main` `3001e4c`)

`apps/mcp-server/tsconfig.build.json` had `declaration: false` while `types`/`exports` pointed at
`dist/src/*.d.ts`, so `apps/server` could not see the package types and the lane worked around it by
building the package twice. Declarations are now emitted by the package build and the workaround is
gone. Proof from a removed `dist` on both packages: `pnpm typecheck` exit 0, `pnpm test` 244 PASS.

## Realtime contract receipt — two live WebSocket clients (`main` `6c08672`)

Overseer probe (not a lane test) against a real `apps/server` boot on `:8793`, fresh SQLite:

- `POST /rooms` → 201 (room + sponsor + scoped token) · `POST /rooms/:id/cards` → 201.
- Two independent `ws` clients on `/rooms/:id/ws?token=…` both received `server.snapshot`
  containing the created card.
- Client A sent `client.moveCard`; **both** clients received `server.cardDelta` at the **same
  sequence (seq 5)**, and `GET /rooms/:id` then reported the persisted `x=111, y=222`.
- Canvas bootstrap calls only routes that exist (`POST /rooms`, `/members`, `/tokens`, `/cards`,
  `/edges`, `GET /rooms/:id`); there is no `GET /rooms/:id/cards`.

## Gap recorded for L08 — no Nexus variant generation yet

`grep -r "fireworks\|FIREWORKS" apps/server/src apps/web/src` matches only a comment in
`checks/evaluator.ts`: the loop measures and keeps/discards, but nothing *generates* variants, so
Race Directions is absent. `acceptMerge` also lands a client-supplied `input.candidate`, so
Synthesize composes nothing server-side. Both assigned to the room lane as L08a.

## L07 gate run — RED, not merged (Overseer, `main` `2d788fb`)

Ran `tests/e2e` myself instead of trusting the lane's "22 passed": **exit 1, 4 failed, 2 skipped,
18 passed**. Two defects, both in the harness lane:

1. **Variable contract mismatch (fixed on main `2d788fb`).** The config set `VITE_ROOM_WS_URL`, which
   nothing reads. The app reads `VITE_ROOM_SERVER_ORIGIN` and the Vite proxy read the same variable
   with a default of `:8787`, while the gate's authority listens on `:8890`. Direct proof:
   `curl http://127.0.0.1:5174/rooms/room_kiln01` → **502** with only `VITE_ROOM_WS_URL` set.
   The proxy target is now `KILN_PROXY_TARGET` (server-side only) so the browser bundle stays
   same-origin, which it must because the authority sends no CORS headers.
2. **Spec assumes a room the app does not join.** `w1-two-browser.spec.ts` expects the seeded
   `room_kiln01`, but `openRoom()` mints a fresh room per browser when there is no stored session and
   no `?room=&token=` link. The failure log shows both contexts in different rooms
   (`/rooms/room_57c574e46bd60efd/ws`) with no `obj_kilnbrief1`. The spec must drive the shipped
   journey: open A, take its room link, open B with that link, then assert sync and recovery.

Note for future runs: `pnpm exec playwright test | tail -60` reports **tail's** exit code, so a red
gate looks green. Run it without a pipe, or with `set -o pipefail`.

## W1 CLOSED — L07 exit gate green on the real stack (`main` `06692de`)

`cd tests/e2e && pnpm exec playwright test` → **27 passed, exit 0**, no pipe.

- Authority `:8890` (REST + WS + SQLite + mounted `/mcp`), canvas `:5174` through the dev proxy via
  `KILN_PROXY_TARGET` — the local two-tab hub is never exercised.
- Two independent browsers on one room link: agent-placed card in both, authority move in both,
  reload recovers from the server, and the socket the page opened is the room the link names.
- Outsider: 401/403 on the socket and on `/mcp`; anonymous `/mcp` 401 + `WWW-Authenticate`.
- Mounted surface: initialize, exactly 8 tools, `read_room`/`read_selection` scoped to the token,
  `place_card_beside` with a real revision link, no approval tool.
- W2 review requests: pinned to one revision, reviewer-only verdicts, a newer revision does not
  satisfy an old review.

Two harness defects were found by running it rather than trusting the lane's report: the dead
`VITE_ROOM_WS_URL` (fixed by `KILN_PROXY_TARGET`, `2d788fb`) and a spec that assumed the app joins a
seeded room (the app mints a fresh demo room per browser; the spec now drives the shipped link flow).

## L08 receipts

- **Race, live** on `:8795` (Overseer probe, not the lane's tests): `POST /loops/:id/race` with
  `count: 3` returned 3 variants with real distinct scores `[1, 0.6667, 0.3333]`, named exactly one
  `keptVariantId` + `keptRevisionId`, `bestScore: 1`, and `GET /loops/:id` read the tree back with 3
  nodes. `synthesize` on an unknown merge → 404.
- **Canvas**: fork/race/synthesize UI with the sparkline drawn on a fixed 0..1 axis from persisted
  `Trial` rows, so a flat 50% run cannot look like a pass.
- **Open security gap pinned by a test**: `recordReviewVerdict` has no `requireHuman`, so an agent
  token can record an `approved` verdict. `w2-review-requests.spec.ts` marks it `test.fail()` so it
  cannot disappear; the fix is routed to the room lane and the annotation must be removed with it.

## L08b receipt — contract fork closed, agent approval now human-only (`main` `898ad4f`)

- Protocol: `Variant.parentVariantId` + `direction` (self-parent refused), `Trial.scoreDelta`,
  `AutoresearchLoop.bestScore`/`bestVariantId`, `MergeStatus: synthesized`, `server.variantCreated` +
  `server.loopUpdated`, and `RoomSnapshot` carrying loops/variants/trials. Server-local copies deleted.
- Security: `recordReviewVerdict` requires a human for an `approved` verdict. The e2e `test.fail()` pin
  is removed and test 22 is now a real 403 assertion — `tests/e2e` **27 passed, exit 0**.
- Gate: 325 unit tests (103 protocol + 55 web + 71 mcp-server + 96 server), typecheck exit 0.
- Cost of the change: it was breaking, not additive — required fields red-lined the canvas's
  `race.test.ts` fixtures, which the Overseer adapted on merge.

## L10 risk-gate receipt — re-run by the Overseer (`main` `da3c711`)

`pnpm --filter @kiln/mcp-server prove:risk` → **RISK_EXIT=0**, 25 PASS: two genuinely external sessions
(stdio child process + Streamable HTTP) on one Brief, both exposing the same 8 tools; each writes a card
the other sees only by asking the room; both open a proposal and neither moves the head; session A is
**SIGKILLed mid-call** and the call dies with it; the room sequence advances only by real writes
(9 → 11); no partial card from the killed call; the HTTP adapter survives an aborted in-flight request;
two fresh sessions reconnect onto the pre-kill head.

**Not yet proven for L10 (why it stays IN_PROGRESS):** a Review Request between the two agents' sponsors,
and a `kiln_pull_accepted` export validated as a Project Kit.

## L09 receipt — ripple drafts and attention, proved live (`main` `63b2c25`)

Overseer probe on `:8796`, fresh SQLite, real HTTP (not the lane's tests):

- `POST /cards` brief + prototype, `POST /edges` with `from: {kind: revision, objectId, revisionId}`
  (an `object`-only edge cannot go stale by design — the edge must pin the revision it was built on).
- Land a new brief revision → `stale[]` names the prototype with the right `edgeId` and
  `staleSinceRevisionId`.
- `POST /ripples/forward {sourceObjectId, sourceRevisionId}` → **201**, one proposal, origin
  `{kind: forward-ripple, sourceObjectId, sourceRevisionId, edgeId}`, payload a real **231-char
  prototype source draft** (not a copy of the brief).
- Pin a comment anchored to the prototype's revision → `POST /ripples/reverse {commentId}` → **201**,
  one proposal targeting the **brief** with an updated `bodyMarkdown`.
- `GET /attention` → **3 entries** for the owner (`stale-card`, `proposal-awaiting-human-decision`, …)
  and **0** for a second sponsor.

Two behaviours worth remembering: a pin comment with `revisionId: null` cannot reverse-ripple (it must
be anchored to a revision), and a ripple proposal's draft lives in `proposal.payload`, not
`proposal.draft.payload`.

## W3 security e2e receipt (`main` `1502dcd`, run by the Overseer)

`cd tests/e2e && pnpm exec playwright test` → **37 passed, exit 0** (up from 27).

New coverage, all against the real stack:
- `w3-security-negatives.spec.ts` — promotion stays human (no approval tool, agent cannot record a
  decision); an agent cannot mint another identity or grow the room; a token can only do what its
  scopes allow; comment text reaches a model **only inside an untrusted fence**; the tool result carries
  no `structuredContent` a model could mistake for its own output; and **no private text leaks** —
  snapshot, history and export are all clean.
- `w3-standalone-mcp.spec.ts` — the standalone `apps/mcp-server` bin (the coverage lost when
  `w1-mcp-handshake.spec.ts` was deleted): initialize + 8 tools + room-scoped read, outsider and missing
  tokens refused, a never-issued token rejected, and the bin and the mounted route agree on one authority.

## L10 receipt — all four legs proven (`main` `1502dcd`)

`pnpm --filter @kiln/mcp-server prove:risk` → **RISK_EXIT=0**, 32 PASS. Beyond the disconnect legs:
owner promotes B's wording as a real revision; A pins a review to exactly that revision naming B's
sponsor; B's agent records `changes_suggested` with a finding; an agent approval is refused
`403 human-only-action` and the review keeps its findings; `kiln_pull_accepted` returns `SPEC.md`
(725 chars) + accepted prototype source + tasks rows, and the open draft never appears in the kit.
