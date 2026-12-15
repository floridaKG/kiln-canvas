# `@kiln/e2e` — Playwright harness

End-to-end suites for Kiln. Scaffolded in L06; W1/W2 suites land here.

This package is intentionally **not** part of the pnpm workspace (the workspace
only globs `apps/*` and `packages/*`), so it installs and runs on its own:

```bash
pnpm --dir tests/e2e install --ignore-workspace
PLAYWRIGHT_BROWSERS_PATH=<shared cache> pnpm --dir tests/e2e exec playwright install chromium
pnpm --dir tests/e2e test
```

Browsers are resolved from `PLAYWRIGHT_BROWSERS_PATH`; no browser path is ever
committed.

## Targets (environment)

| Variable | Default | Meaning |
|---|---|---|
| `KILN_E2E_PORT` | `8890` | Port the suite boots the authority on |
| `KILN_E2E_WEB_PORT` | `5174` | Port the suite boots the canvas on |
| `KILN_ROOM_URL` | `http://127.0.0.1:${KILN_E2E_PORT}` | Authority under test (`apps/server`) |
| `KILN_WEB_URL` | `http://127.0.0.1:${KILN_E2E_WEB_PORT}` | Web app under test (`apps/web`) |
| `KILN_MCP_HTTP_URL` | `${KILN_ROOM_URL}/mcp` | Live MCP Streamable HTTP endpoint (`…/mcp`) |
| `KILN_MCP_TOKEN` | unset | Sponsor bearer token for the MCP handshake spec |

Both ports are overridable because a merge gate and a lane's proof run share one
host, and `strictPort` turns a taken port into `EADDRINUSE` instead of a stack
shared by two runs.

## Projects

| Project | Devices | Scope |
|---|---|---|
| `chromium` | Desktop Chrome 1440×900 | All specs |
| `chromium-mobile` | Pixel 7 | `*mobile*.spec.ts` |
| `chromium-second-browser` | Desktop Chrome 1280×800 | `*two-browser*.spec.ts` |

The second-browser project exists because W1 requires two independent browser
contexts editing the same room.

## Specs

| File | Needs a server | Proves |
|---|---|---|
| `specs/harness.spec.ts` | no | Chromium launches, runs page JS, and two isolated contexts coexist |
| `specs/w1-mcp-handshake.spec.ts` | `KILN_MCP_HTTP_URL` + `KILN_MCP_TOKEN` | Unauthenticated JSON-RPC is refused with 401; authenticated client initializes, lists the 8 canonical tools, and reads a room scoped to its sponsor |

A spec that needs a target **skips with a reason** when its environment is
absent — a skip is not a pass, and CI must set the variables before W1 can be
declared green.

## Still to come (W1/W2)

- Two-browser realtime sync, reconnect recovery, outsider rejection.
- Full hero journey: PM agent + Eng agent + Fireworks Nexus loop on one board.
- Negative proofs: agent cannot approve, revoked token stops updates, untrusted
  comment framing visible in the UI.
