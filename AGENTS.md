# Kiln (`kiln-canvas`) — Repository Agent Contract & Product Spec

## Product Vision (Locked v1)
**Kiln is Visual Git + Live CI + Causal Blueprint for Multiplayer Project Mockups.**
Teams and each teammate's own local AI agent (via BYO-MCP) collaborate on one live spatial board to mock up real projects, stress-test and iterate at Fireworks Nexus ultra-fast speeds, approve verified work, and pull accepted specs + working code straight into their repo.

### Core Primitives
1. **3 Connected Card Types:**
   - `brief`: Markdown + requirements checklist (goals, constraints, open questions).
   - `prototype`: Sandboxed live interactive HTML/CSS/JS mockup with Desktop/Mobile viewport toggle, element/coordinate **Pin Comments**, and a **Live Check Bar** (fast deterministic <200ms checks: zero console/runtime errors, zero 390px horizontal overflow, contrast/a11y, custom DOM assertions).
   - `tasks`: Structured checklist/table with owners (human or agent), status, and acceptance criteria.
2. **Typed Causal Edges (`drives`, `revises`, `verifies`, `merges`):**
   - Editing `brief` marks downstream `prototype` / `tasks` as **Stale** with one-click forward ripple proposals.
   - Pin-commenting or updating `prototype` can **reverse-ripple** proposed diffs back to `brief` and `tasks`.
3. **Spatial Git + Live CI + Visual Cherry-Pick Merge:**
   - Fork a prototype into competing live branches (human/agent proposals or Nexus **Race Directions**).
   - Run live Fireworks Nexus `Try -> Measure -> Keep/Discard` Autoresearch CI loops against real Check Bar assertions + pin comments, plotting kept/discarded variants and live score deltas directly on the canvas.
   - **Cherry-Pick Merge / Synthesize:** Select two competing branches and fuse their winning parts into one green-CI candidate for human **Compare** and **Accept**.
4. **BYO-MCP & Governance (Anvil + CELLO inspired, 100% greenfield):**
   - One-click **Connect My Agent** modal issues a scoped Bearer token bound to its human sponsor (`Alex's Agent`, `Maya's Agent`).
   - Stateless Remote Streamable HTTP `/mcp` + stdio adapter (`apps/mcp-server`) exposing scoped read/write/propose/review/`kiln_pull_accepted` tools.
   - Immutable revisions; agents write Proposals/Drafts or `changes_suggested` review findings only — **humans alone approve/promote**, and stale approvals are rejected (`409`).
   - One-click **Export Project Kit** (`SPEC.md` + working `prototype/` + `tasks.json`).

## Engineering & Competition Rules
- **Buildathon track:** `indie` · **Model option:** `open-closed` (Fireworks Nexus `auto`).
- **Hard rule 1 (Nexus-only coding):** All implementation runs exclusively through Fireworks Nexus Auto (`auto`). No non-Nexus models or external coding harnesses.
- **Hard rule 2 (Public repository hygiene):** Never commit secrets, API keys, local filesystem paths, private planning docs, or code from unrelated repositories. Pre-commit hygiene hook is enforced.
- **Hard rule 3 (Disjoint lane ownership):**
  - `lane/room` (`packages/protocol/`, `apps/server/`): Zod schemas, room authority server, WS realtime sync, SQLite revisions, Nexus runner, `/mcp` endpoint, Export Kit.
  - `lane/canvas` (`apps/web/`): React Flow spatial canvas, editorial studio UI, 3 card nodes, sandboxed iframe prototype viewer, Pin Comments, Check Bar, Autoresearch variant tree, Compare/Merge/History/Connect Agent modals.
  - `lane/mcp` (`apps/mcp-server/`, `tests/e2e/`): Stdio/HTTP MCP adapter, 2-agent multiplayer integration tests, security negative proofs, real Chromium Playwright E2E suite.
- **Hard rule 4 (Proof before landing):** Every slice passes `pnpm typecheck` and real behavior/E2E tests before merge to `main`. Never fabricate test output or fake scores.
