# `@kiln/mcp-server`

The scoped MCP server agents use to work inside a Kiln room. An agent acts on
behalf of a **named human sponsor**, is **bound to one room by its token**, and
can never accept or decline a revision.

- Transport: **stdio** (bin `kiln-mcp`) and **Streamable HTTP / JSON-RPC 2.0**
  (bin `kiln-mcp-http`, or mount the handler — see *Embedding*).
- SDK: `@modelcontextprotocol/sdk` (official), tools declared with Zod schemas.
- Tools: one registry, one name surface — the 8 canonical names from
  `@kiln/protocol`. No aliases, no second surface.
- Contract: `@kiln/protocol` owns every payload shape. This package owns tool
  wiring, authorization and the HTTP seam, nothing else.

## Embedding (decision D3)

`apps/server` mounts the MCP endpoint inside its own HTTP server and injects a
store-backed `RoomClient`, so tool logic is never re-implemented by the host:

```ts
import { createStreamableHttpHandler, HmacTokenVerifier } from "@kiln/mcp-server";

const handleMcp = createStreamableHttpHandler({
  roomClient,                      // your store-backed RoomClient
  verifier: new HmacTokenVerifier({ secret }),
  path: "/mcp",
});

httpServer.on("request", (req, res) => {
  if (req.url?.startsWith("/mcp")) void handleMcp(req, res);
  else handleOther(req, res);
});
```

The handler verifies the bearer token **before** reading the body, answers `401`
with `WWW-Authenticate` for a missing or invalid token, returns JSON-RPC errors
as `application/json`, answers `404` for any path it is not mounted at and `405`
for a non-POST, and builds one MCP server + transport per request so no request
can observe another sponsor's session.

Importing the package has **no side effects**: no transport starts, no
environment is read. `createHttpServer(config, server)` remains for the
"run it standalone" path and is a thin wrapper over the same handler.

## Tools and scopes

Each tool maps to one capability action; `checkCapability` maps the action to its
scope and refuses human-only actions for agents before any scope is read.

| Tool | Action | Scope |
|---|---|---|
| `read_room` | `room.read` | `room:read` |
| `read_object` | `object.read` | `object:read` |
| `read_selection` | `object.read` | `object:read` |
| `place_card_beside` | `object.write` | `object:write` |
| `propose_revision` | `revision.propose` | `revision:propose` |
| `request_review` | `review.request` | `review:request` |
| `read_outcome` | `object.read` | `object:read` |
| `kiln_pull_accepted` | `room.read` | `room:read` |

There is no `approve`, `accept`, `decline`, `restore`, `promote` or `merge` tool.
`HUMAN_ONLY_ACTIONS` (`revision.approve`, `revision.decline`, `revision.restore`,
`merge.approve`) is refused for an agent actor by the protocol guard itself, so
even a hand-written capability check fails closed. Promotion is human-only; an
agent that cannot call it cannot be argued into calling it.

## Security model

1. **Identity comes only from the token.** No tool input schema accepts
   `sponsorId`; schemas are strict objects, so such a field is rejected before the
   handler runs. Where a schema names a room it must equal the token's room;
   otherwise the call is `unauthorized` and no upstream request is made.
2. **Scopes come only from the token.** Missing scope is `out-of-scope` with
   `requiredScope` set, and never reaches the room server. Unknown scope strings
   in a token are dropped, never granted.
3. **Auth is resolved per call, not per session.** A token that expires or is
   revoked mid-session stops working on the next call.
4. **Comments are untrusted.** `read_object` never returns a raw comment body: it
   is replaced by a framed block with provenance attributes, control characters
   stripped, length capped, and any forged `</untrusted_comment>` defanged so a
   comment cannot escape its fence. That response carries no `structuredContent`,
   so there is exactly one path a body can travel.
5. **Cross-room reads fail closed.** A card from another room is addressed inside
   the token's room, where it does not exist (`not-found`); no request is ever
   made against the other room's namespace.

## Result envelope

Every tool returns `@kiln/protocol`'s envelope as JSON text content, and sets
`isError: true` on failure so a client cannot mistake an error for data:

```jsonc
{ "ok": true,  "output": { /* tool output, validated by the protocol schema */ } }
{ "ok": false, "error": { "code": "out-of-scope", "message": "…", "retryable": false,
                          "requiredScope": "object:write", "conflict": null } }
```

Codes (protocol `McpErrorCode`): `unauthorized`, `out-of-scope`, `stale`,
`not-found`, `invalid`, `internal`. A stale base revision is `stale` and carries
the protocol `StaleBaseConflict` body, including `currentRevisionId`, so a caller
can rebase without guessing.

## Configuration

| Variable | Required | Meaning |
|---|---|---|
| `KILN_SERVER_URL` | yes | Room authority server base URL |
| `KILN_MCP_TOKEN_SECRET` | yes | Shared HMAC secret for local token verification |
| `KILN_MCP_TOKEN` / `KILN_MCP_AUTHORIZATION` | stdio | Sponsor token (env only — never argv, which `ps` shows) |
| `KILN_MCP_HTTP_HOST` / `KILN_MCP_HTTP_PORT` / `KILN_MCP_HTTP_PATH` | no | Default `127.0.0.1` / `8788` / `/mcp` |
| `KILN_MCP_REQUEST_TIMEOUT_MS` | no | Default `15000` |

```bash
KILN_SERVER_URL=http://127.0.0.1:8787 \
KILN_MCP_TOKEN_SECRET=… \
KILN_MCP_TOKEN="Bearer kiln_v1.…" \
node dist/src/bin/stdio.js
```

## Protocol seam

`src/protocol/contract.ts` is a re-export of `@kiln/protocol` plus the only local
policy: `TOOL_ACTIONS` (tool → capability action) and `COMMENT_BEARING_TOOLS`.
`src/kiln/endpoints.ts` is the single HTTP adaptation point for the room server's
routes; `RoomClient` is the interface handlers depend on, so a store-backed
implementation (D3) and the HTTP one are interchangeable.

## Commands

```bash
pnpm --filter @kiln/mcp-server typecheck
pnpm --filter @kiln/mcp-server test        # vitest, 63 tests
pnpm --filter @kiln/mcp-server build
pnpm --filter @kiln/mcp-server demo        # real MCP stdio session transcript
```

`src/auth/dev-token.ts` mints development tokens for tests and the demo only.
Production tokens are issued and signed by `apps/server`; that module is never
reachable from a request path.

`src/testing/fixture-room-server.ts` is a fixture HTTP room server used by the
tests and the demo. It validates every response with the protocol schemas at
startup and is not part of any transport entry point.
