# kiln-canvas

Built for the Fireworks Ultra-fast Buildathon (Dec 14-20, 2026) · Track: `indie` · Model option: `open-closed`.

## Concept

Kiln: Multiplayer Autoresearch Artifact Canvas — independent humans and independent MCP agents collaboratively create, review, and run live Try->Measure->Keep/Discard Autoresearch loops on interactive artifacts at Fireworks Nexus speeds, with private context boundaries and human-only promotion.

## One command

A cold start from a fresh clone: install, build, boot the authority and the canvas, run the hero journey, and print a receipt.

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

Requires Node 26 and pnpm 10 (`packageManager` pins pnpm; the run above was measured on Node v26.13.1, pnpm 10.0.0): **14.9 s wall clock**, 8 of 8 steps, on a warm pnpm store. With an empty store the same run takes 23.3 s, almost all of it `pnpm build`.

The step that moves most is the build: it went from 7.4 s to 8.5 s as the workspace grew. Nothing else drifted by more than a few hundred milliseconds.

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

Then open `http://127.0.0.1:5173/`, create a room, and invite yourself into a second browser profile.

### A demo room that is already alive

A fresh browser mints its own empty room, which is a poor first look. To open the canvas on a
project that is already worked, seed one through the authority's own routes:

```bash
# with the authority above still running on :8787
pnpm --filter @kiln/server seed:demo
```

It creates one room — a pricing-page brief, a TSX prototype that compiles through the compile
endpoint, a tasks card with a human claim, an agent claim, a self-serve row and an open row, a
member and an observer, an open proposal, a stale card and a pinned review — then prints the room
id, a single-use invite link and a local owner session. Running it again reports the same room
instead of creating a second one: the room is remembered in a `0600` file under the OS temp
directory, and nothing is written into the repository. `PORT` (or `KILN_AUTHORITY_URL`) and
`KILN_DEMO_WEB` choose where it talks and which canvas origin the printed links name.

## MCP server

Agents reach Kiln over MCP. The authority already mounts the same eight tools at `POST /mcp`; the standalone server exposes them over stdio or Streamable HTTP.

```bash
# stdio, from a checkout (there is no published stdio package — the modal offers
# the Streamable HTTP endpoint instead)
KILN_SERVER_URL=http://127.0.0.1:8787 pnpm --filter @kiln/mcp-server start

# Streamable HTTP on 127.0.0.1:8788/mcp
KILN_SERVER_URL=http://127.0.0.1:8787 KILN_MCP_TOKEN=<room token> pnpm --filter @kiln/mcp-server start:http
```

The token is read from the environment only — never from argv, where `ps` would expose it. `KILN_MCP_HTTP_PORT` and `KILN_MCP_HTTP_PATH` override the bind.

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

## Layout

| Path | What lives there |
|---|---|
| `packages/protocol` | Wire schemas: cards, revisions, proposals, checks, MCP tool contracts, the export kit |
| `apps/server` | Room authority: HTTP + realtime, authority and privacy rules, checks, export |
| `apps/mcp-server` | The MCP surface agents talk to (stdio and HTTP), plus the fixture room server |
| `apps/web` | The canvas: board, attention inbox, sandboxed prototype runtime |
| `tests/e2e` | Playwright suites, the cold start, and the shared harness |

See `DISCLOSURES.md` for prior planning and AI/Nexus disclosure.
