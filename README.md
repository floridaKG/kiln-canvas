# kiln-canvas

Built for the Fireworks Ultra-fast Buildathon (Dec 14-20, 2026) · Track: `indie` · Model option: `open-closed`.

## What it is

**Kiln is Visual Git + Live CI + Causal Blueprint for Multiplayer Project Mockups.** Independent humans and each teammate's own local AI agent (via BYO-MCP) collaborate on one live spatial board to mock up real projects, stress-test them with live Autoresearch CI, approve verified work, and pull accepted specs plus working code straight into their repo.

### Landed capabilities

- **Spatial multiplayer canvas** — React Flow board with live presence, shared room state over WebSocket, invites and roles, and an Attention Inbox for stale cards, open proposals and unanswered reviews.
- **Causal cards and ripples** — `brief`, `prototype` and `tasks` cards joined by typed `drives`, `revises`, `verifies` and `merges` edges. Editing a brief marks downstream cards stale with one-click forward ripple proposals; pin comments and prototype edits reverse-ripple proposed diffs back to the brief and tasks.
- **Live synced TSX prototypes** — Sandboxed interactive prototypes compiled and rendered in the canvas with Desktop/Mobile viewport toggle, a deterministic Check Bar (zero console/runtime errors, zero 390px horizontal overflow, contrast/a11y, custom DOM assertions), and DOM-anchored pin comments that stay attached to the element across revisions.
- **Autoresearch variant race** — Fork a prototype into competing live branches, run `Try -> Measure -> Keep/Discard` loops against real Check Bar assertions and pin comments, plot kept/discarded variants on the canvas, and inspect the live **Score Frontier** with optional Chromium visual evaluation (`KILN_CHECK_EVALUATOR=visual`).
- **Cherry-Pick Merge Studio and Time-Travel replay** — Select two competing branches and fuse their winning parts into one green-CI candidate, compare revisions side by side, and replay the room's revision history to inspect how a decision was reached.
- **Approval Queue and human-only promotion** — Immutable revisions, scoped agent tokens bound to a human sponsor, and `changes_suggested` review findings. Agents can propose and review; humans alone approve or promote, and stale approvals are rejected with `409`.
- **Drop-to-Import and share preview** — Drop a prototype file or snippet onto the board to import it, and open `/p/:roomId/:cardId` for a clean share preview with pin comments and change suggestions.
- **`kiln_pull_accepted` export kit** — Pull accepted work as a Project Kit (`SPEC.md`, working `prototype/`, `tasks.json`, and runnable Playwright tests) over HTTP or the mounted MCP surface.
- **BYO OpenAI-compatible provider / zero vendor lock-in** — Point a room at any OpenAI-compatible endpoint (including Fireworks Nexus) for live variant generation, or use the deterministic offline generator by default. No provider is required to run the product.

## Judge Quickstart

### 1. Cold start (one command)

From a fresh clone, install, build, boot the authority and canvas, run the hero journey, and print a receipt:

```bash
git clone https://github.com/floridaKG/kiln-canvas.git && cd kiln-canvas
./tests/e2e/cold-start.sh
```

It clones the repo into a temp directory, installs and builds from nothing, boots both servers on free ports, and drives the journey over the product's own HTTP surface: create a room, invite a member by code, place a brief and a prototype, mint an agent token inside the run, propose a revision, land and accept it as a human, write live room state, pin a comment, pull the export kit through the mounted MCP surface, and load the canvas through its dev proxy.

Every step prints `PASS` or `FAIL` with its exit code and wall clock, then the receipt repeats them with the total. Any failure stops the run, prints the tail of that step's log, prints the receipt, and exits non-zero.

| Variable | Default | Meaning |
|---|---|---|
| `KILN_REPO_URL` | this checkout's `origin` | Repo to clone |
| `KILN_REPO_REF` | `main` | Ref to clone |
| `KILN_TMPDIR` | `/tmp` | Where the temp clone is created |
| `KILN_KEEP` | `0` | `1` keeps the temp directory for debugging |

Requires Node 26 and pnpm 10 (`packageManager` pins pnpm). The reference run on Node v26.13.1 and pnpm 10.0.0 took **18.5 s wall clock**, 8 of 8 steps, on a warm pnpm store: clone 0.8 s, install 2.0 s, build 11.5 s, authority 1.6 s, canvas 1.7 s, hero journey 0.7 s. With a cold pnpm store the install is network-bound (20-60 s); the build stays about the same.

### 2. One-process production / Docker

The authority serves the built canvas itself (`KILN_WEB_DIST`), and the canvas calls its own origin, so the whole product is one Node process and one SQLite file:

```bash
# from a checkout
PORT=8080 KILN_DB=/data/kiln.sqlite ./scripts/serve-production.sh

# or as an image
docker build -t kiln-canvas .
docker run --rm -p 8080:8787 -v kiln-data:/data kiln-canvas
```

The image installs from the lockfile, builds the workspace, and runs the authority with the built canvas; the SQLite file lives on the `/data` volume so a restart keeps the room.

What the host must provide:

| Need | Why |
|---|---|
| Node 26 and pnpm 10 | the authority runs TypeScript directly and the script builds the workspace |
| A writable disk for `KILN_DB` | the room, its revisions and its event log are one SQLite file; an ephemeral disk loses the room on restart |
| WebSocket upgrade passthrough | the room socket is the realtime transport; an HTTP-only proxy loads the page and then never updates |

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `8787` | the one port both the canvas and the API answer on |
| `HOST` | `0.0.0.0` | bind address |
| `KILN_DB` | `./kiln.sqlite` | the SQLite file |
| `KILN_WEB_DIST` | `apps/web/dist` | the built canvas the authority serves |
| `KILN_CHECK_EVALUATOR` | unset | `visual` turns on the headless-Chromium check evaluator (needs a Chromium build); unset measures deterministically without one |

### 3. Seeded demo room

With the authority running (dev or one-process), seed a room that is already alive:

```bash
pnpm --filter @kiln/server seed:demo
```

It creates one room — a pricing-page brief, a TSX prototype that compiles through the compile endpoint, a tasks card with a human claim, an agent claim, a self-serve row and an open row, a member and an observer, an open proposal, a stale card and a pinned review — then prints the room id, a single-use teammate link, the judge link and a local owner session. The judge link is a bounded multi-use link (member, 200 redemptions and 30 days by default), so one URL can be handed to many reviewers without a first visitor burning it, and a judge can pin a comment and propose a change; approval stays with a card's owner, so the link confers no power over anyone's work. `KILN_DEMO_JUDGE_USES` and `KILN_DEMO_JUDGE_ROLE` (set it to `observer` for a read-only share) change what it confers. Running the script again reports the same room instead of creating a second one, and reprints a remembered link only while the authority still has a redemption left on it: the room is remembered in a `0600` file under the OS temp directory, and nothing is written into the repository. `PORT` (or `KILN_AUTHORITY_URL`) and `KILN_DEMO_WEB` choose where it talks and which canvas origin the printed links name.

## Running it by hand

The same steps the cold start performs, in the same order, on a checkout you already have:

```bash
pnpm install --frozen-lockfile
pnpm build
```

The build must print `@kiln/protocol plain-node import OK (… exports)`; that line is the protocol package's own proof that it resolves by package name from plain Node, not from a `dist` that happened to exist.

Boot the room authority (SQLite file, default port 8787):

```bash
PORT=8787 HOST=127.0.0.1 KILN_DB=./kiln.sqlite node apps/server/src/main.ts
```

Boot the canvas (Vite dev server, proxying `/rooms` and `/api` to the authority):

```bash
KILN_PROXY_TARGET=http://127.0.0.1:8787 pnpm --dir apps/web dev --host 127.0.0.1 --port 5173
```

Then open `http://127.0.0.1:5173/`, create a room, and invite yourself into a second browser profile. To open the canvas on a project that is already worked, run the seed command from the Judge Quickstart above.

## MCP server

Agents reach Kiln over MCP. The authority already mounts the same tools at `POST /mcp`; the standalone server exposes them over stdio or Streamable HTTP.

```bash
# stdio, from a checkout (there is no published stdio package — the modal offers
# the Streamable HTTP endpoint instead)
KILN_SERVER_URL=http://127.0.0.1:8787 pnpm --filter @kiln/mcp-server start

# Streamable HTTP on 127.0.0.1:8788/mcp
KILN_SERVER_URL=http://127.0.0.1:8787 KILN_MCP_TOKEN=<room token> pnpm --filter @kiln/mcp-server start:http
```

The token is read from the environment only — never from argv, where `ps` would expose it. `KILN_MCP_HTTP_PORT` and `KILN_MCP_HTTP_PATH` override the bind.

Connect an agent from the canvas through **Connect My Agent**, which issues a scoped Bearer token bound to its human sponsor. The `kiln_pull_accepted` tool returns the accepted Project Kit, including `SPEC.md`, the working prototype and runnable Playwright tests.

## Known limitations

Required honest disclosure (Buildathon Rules 3 & 8):

- **Variant generation defaults to deterministic offline.** The Autoresearch loop uses a deterministic offline variant generator unless a live OpenAI-compatible / Fireworks Nexus provider is configured per room. Configure your own OpenAI-compatible endpoint to exercise live model generation; no vendor is hard-wired.
- **Single-node SQLite authority.** Rooms, revisions and the event log live in one local SQLite file served by one Node process. There is no horizontal scaling, replication or multi-region sync.
- **Visual check evaluator requires Chromium.** `KILN_CHECK_EVALUATOR=visual` runs the headless-Chromium visual evaluator and needs a Chromium build available on the host. Without it, checks measure deterministically without a browser.
- **Bounded demo links.** The seeded judge link is scoped, expiring and redemption-limited by design; approval and promotion remain human-only and card-owner-scoped.

## Tests

```bash
pnpm test       # protocol, server, mcp-server, web
pnpm typecheck  # every workspace package
```

The Playwright suite lives in its own package (`tests/e2e`, deliberately outside the workspace globs) because it installs browsers:

```bash
pnpm --dir tests/e2e install --ignore-workspace --frozen-lockfile
PLAYWRIGHT_BROWSERS_PATH=<shared cache> pnpm --dir tests/e2e exec playwright install chromium
pnpm --dir tests/e2e test
```

It boots its own authority and canvas on `KILN_E2E_PORT` (8890) and `KILN_E2E_WEB_PORT` (5174); see `tests/e2e/README.md` for the full target table and what each spec proves.

The judge's spine has its own proof, against the one-process build rather than a dev server: it boots `scripts/serve-production.sh` on a free port with a fresh database, seeds the demo room, takes the judge link, and drives it in two real Chromium browsers — the board renders, the second browser joins on the same link, a pin comment lands in both without a reload, and no console error is logged.

```bash
./apps/server/scripts/prove-one-process.sh     # PORT=8920 to move it
```

## Layout

| Path | What lives there |
|---|---|
| `packages/protocol` | Wire schemas: cards, revisions, proposals, checks, MCP tool contracts, the export kit |
| `apps/server` | Room authority: HTTP + realtime, authority and privacy rules, checks, export, Nexus runner, `/mcp` |
| `apps/mcp-server` | The MCP surface agents talk to (stdio and HTTP), plus the fixture room server |
| `apps/web` | The canvas: board, attention inbox, sandboxed prototype runtime, merge studio, share preview |
| `tests/e2e` | Playwright suites, the cold start, and the shared harness |

See `DISCLOSURES.md` for prior planning and AI/Nexus disclosure.
