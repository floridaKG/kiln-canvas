# `@kiln/mcp-server`

The scoped MCP server agents use to work inside a Kiln room. An agent acts on
behalf of a **named human sponsor**, is **bound to one room by its token**, and
can never accept or decline a revision.

- Transport: **stdio** (`src/index.ts`) and **Streamable HTTP / JSON-RPC 2.0**
  (`src/http.ts`, `POST /mcp`, stateless).
- SDK: `@modelcontextprotocol/sdk` (official), tools declared with Zod schemas.
- Tools: one registry, one name surface — 8 canonical names from `@kiln/protocol`.

## Tools and scopes

| Tool | Scope | What it does |
|---|---|---|
| `read_room` | `room:read` | Room, cards, accepted revisions, framed comments |
| `read_object` | `room:read` | One card in the token's room |
| `read_selection` | `room:read` | Current spatial selection |
| `place_card_beside` | `room:write` | Create a card next to an existing one |
| `propose_revision` | `room:write` | Propose a revision from the current accepted base |
| `request_review` | `review:request` | Pin a review request to one revision |
| `read_outcome` | `room:read` | Outcome of a prior call (accepted/declined/stale/…) |
| `kiln_pull_accepted` | `export:read` | Export the accepted project kit |

There is no `approve`, `accept`, `decline`, `promote` or `merge` tool. Promotion
is human-only; an agent that cannot call it cannot be argued into calling it.

## Security model

1. **Identity comes only from the token.** No tool input schema accepts
   `sponsorId` or `roomId`; both are strict objects, so such a field is rejected
   before the handler runs. `CallContext.roomId` is read from verified claims and
   is the only room id used to build outbound URLs.
2. **Scopes come only from the token.** Each tool requires exactly one scope;
   missing scope is `out_of_scope` and never reaches the room server. Unknown
   scope strings in a token are dropped, never granted.
3. **Auth is resolved per call, not per session.** A token that expires or is
   revoked mid-session stops working on the next call.
4. **Comments are untrusted.** Comment bodies are never returned raw: they are
   wrapped in `<untrusted_comment …>` with provenance attributes, control
   characters stripped, length capped, and any forged `</untrusted_comment>` tag
   defanged so a comment cannot escape its fence.
5. **Cross-room reads fail closed.** A card from another room is addressed inside
   the token's room, where it does not exist (`not_found`); no request is ever
   made against the other room's namespace.

## Result envelope

```jsonc
{ "ok": true,  "tool": "read_room", "roomId": "room-alpha", "sponsorId": "sponsor-ada", "data": { } }
{ "ok": false, "tool": "read_room", "error": { "code": "unauthorized", "message": "…", "details": { "reason": "expired" } } }
```

Codes: `unauthorized`, `out_of_scope`, `stale`, `invalid_input`, `not_found`,
`upstream_error`. Failures set `isError: true` so a client cannot mistake them
for data. `details.reason` refines `unauthorized`: `missing_token`,
`malformed_token`, `bad_signature`, `missing_claim`, `expired`, `room_mismatch`,
`upstream_rejected`.

## Configuration

| Variable | Required | Meaning |
|---|---|---|
| `KILN_SERVER_URL` | yes | Room authority server base URL (L04) |
| `KILN_MCP_TOKEN_SECRET` | yes | Shared HMAC secret for local token verification |
| `KILN_MCP_TOKEN` / `KILN_MCP_AUTHORIZATION` | stdio | Sponsor token (env only — never argv) |
| `KILN_MCP_HTTP_HOST` / `KILN_MCP_HTTP_PORT` / `KILN_MCP_HTTP_PATH` | no | Default `127.0.0.1` / `8788` / `/mcp` |
| `KILN_MCP_REQUEST_TIMEOUT_MS` | no | Default `15000` |

stdio example:

```bash
KILN_SERVER_URL=http://127.0.0.1:8787 \
KILN_MCP_TOKEN_SECRET=… \
KILN_MCP_TOKEN="Bearer kiln_v1.…" \
node dist/src/index.js
```

## Protocol seam

`src/protocol/contract.ts` is the **only** place tool names and input schemas are
declared. It currently mirrors the names announced for `@kiln/protocol`
(`read_room`, `read_object`, `read_selection`, `place_card_beside`,
`propose_revision`, `request_review`, `read_outcome`, `kiln_pull_accepted`).
When that package's SHA lands, this module becomes
`export { … } from "@kiln/protocol";` and no consumer changes.

`src/kiln/endpoints.ts` is the single HTTP adaptation point for `apps/server`'s
routes. `RoomClient` (`src/kiln/client.ts`) is the interface the tool handlers
depend on, so a remote verifier or a different transport does not touch tools.

## Commands

```bash
pnpm --filter @kiln/mcp-server typecheck
pnpm --filter @kiln/mcp-server test        # vitest, 50 tests
pnpm --filter @kiln/mcp-server build
pnpm --filter @kiln/mcp-server demo        # real MCP stdio session transcript
```

`src/auth/dev-token.ts` mints development tokens for tests and the demo only.
Production tokens are issued and signed by `apps/server`; that module is never
reachable from a request path.

`src/testing/fixture-room-server.ts` is a fixture HTTP room server used by the
tests and the demo. It is not part of any transport entry point.
