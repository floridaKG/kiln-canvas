# kiln-canvas — Repository Agent Contract

- **Buildathon track:** indie
- **Nexus model option:** open-closed (Nexus Auto)
- **Hard rule 1 (Nexus-only coding):** All implementation work runs exclusively through Fireworks Nexus Auto (`model: auto`) via isolated Nexus-locked Pi and Factory Droid profiles under the registered Buildathon account. No non-Nexus subagents or external coding harnesses.
- **Hard rule 2 (Public repository hygiene):** Never commit secrets, API keys, local filesystem paths, private prompts, or code from unrelated private repositories.
- **Hard rule 3 (Disjoint lane ownership):**
  - `lane/room`: `packages/protocol/`, `apps/server/`
  - `lane/canvas`: `apps/web/`
  - `lane/mcp`: `apps/mcp-server/`
  - `prover`: `tests/e2e/`
- **Hard rule 4 (Proof before landing):** Every commit to `main` passes `pnpm typecheck` and affected tests.
