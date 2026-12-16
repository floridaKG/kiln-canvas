import { defineConfig, devices } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/**
 * Kiln E2E configuration (W1/W2 suites).
 *
 * Browsers come from `PLAYWRIGHT_BROWSERS_PATH` (set in the environment by the
 * operator). Never hardcode a browser path here: the public repo must not carry
 * local filesystem paths.
 *
 * The W1 exit gate boots the **real** stack, with no fakes anywhere:
 *
 *   :8890  apps/server   room authority — REST + WebSocket + SQLite, and since
 *                        L04b the mounted MCP handler at `/mcp` (the D3 seam).
 *   :5174  apps/web      the spatial studio, talking to that authority through the
 *                        Vite dev proxy (`KILN_PROXY_TARGET`), never the local
 *                        two-tab hub.
 *
 * `apps/web` pins `ROOM_ID = room_kiln01` and `POST /rooms` always generates a
 * fresh id, so `specs/support/seed-room.ts` seeds that exact room through the
 * authority's own `Repository` (protocol schemas, no SQL strings) before either
 * server starts. When the app grows a `VITE_ROOM_ID`, the seed script can go.
 *
 * Targets are supplied by environment so the same suite runs against a local dev
 * server, a preview build, or the deployed judge demo:
 *
 *   KILN_E2E_PORT          default 8890   the authority the suite boots
 *   KILN_E2E_WEB_PORT      default 5174   the canvas the suite boots
 *   KILN_ROOM_URL         default http://127.0.0.1:${KILN_E2E_PORT}   (apps/server)
 *   KILN_MCP_HTTP_URL     default ${KILN_ROOM_URL}/mcp    (the mounted handler)
 *   KILN_WEB_URL          default http://127.0.0.1:${KILN_E2E_WEB_PORT}   (apps/web)
 *   KILN_E2E_SKIP_SERVERS=1  do not boot anything (probe externally running ones)
 *
 * The two ports are the suite's own and must be overridable: a merge gate and a
 * lane's proof run at the same time on one host, and strictPort turns a shared
 * port into EADDRINUSE rather than a silently shared stack.
 *
 * Run: pnpm --dir tests/e2e test
 */

const ROOM_PORT = Number(process.env["KILN_E2E_PORT"] ?? 8890);
// 5174, not vite's default 5173: another worktree on this host may already own
// 5173, and reusing a foreign dev server would silently prove the wrong app.
const WEB_PORT = Number(process.env["KILN_E2E_WEB_PORT"] ?? 5174);

export const ROOM_URL = process.env["KILN_ROOM_URL"] ?? `http://127.0.0.1:${ROOM_PORT}`;
export const MCP_URL = process.env["KILN_MCP_HTTP_URL"] ?? `${ROOM_URL}/mcp`;
const WEB_URL = process.env["KILN_WEB_URL"] ?? `http://127.0.0.1:${WEB_PORT}`;
const SKIP_SERVERS = process.env["KILN_E2E_SKIP_SERVERS"] === "1";

/**
 * SQLite lives under .tmp/ (gitignored). It must not live in test-results/:
 * Playwright wipes its outputDir before the servers start, which leaves the
 * database path dangling and the authority fails to open it.
 */
const dbDir = join(process.cwd(), ".tmp");
mkdirSync(dbDir, { recursive: true });
const dbPath = join(dbDir, `kiln-e2e-${process.pid}-${Date.now()}.sqlite`);

export default defineConfig({
  testDir: "./specs",
  outputDir: "./test-results",
  fullyParallel: false,
  forbidOnly: Boolean(process.env["CI"]),
  retries: process.env["CI"] ? 1 : 0,
  workers: 1,
  reporter: process.env["CI"]
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : [["list"]],

  timeout: 60_000,
  expect: { timeout: 15_000 },

  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    actionTimeout: 15_000,
    navigationTimeout: 20_000,
  },

  webServer: SKIP_SERVERS
    ? undefined
    : [
        {
          // The room authority: real REST, real WebSocket, real SQLite, and the
          // MCP handler mounted at /mcp. The seed runs first so room_kiln01 — the
          // id apps/web pins — exists before anything connects.
          command: `node specs/support/seed-room.ts ${dbPath} && node ../../apps/server/src/main.ts`,
          url: `${ROOM_URL}/rooms/room_kiln01`,
          // Never reuse: a server left behind by an earlier run (or by another
          // worktree) would answer for a different database and the gate would
          // be proving someone else's stack.
          reuseExistingServer: false,
          timeout: 90_000,
          stdout: "pipe",
          stderr: "pipe",
          env: {
            PORT: String(ROOM_PORT),
            HOST: "127.0.0.1",
            KILN_DB: dbPath,
            // The hero journey races variants and asserts the kept variant's real
            // screenshot; only the visual evaluator records one. It is the only spec
            // that runs a race, so the extra browser cost stays contained.
            KILN_CHECK_EVALUATOR: "visual",
            // A developer shell with OPENAI_API_KEY exported must not turn the gate
            // into a live provider call: without this the authority selects the
            // provider generator and the hero race 502s on an unreachable endpoint.
            // `deterministic` is the offline sweep; it is the only non-provider kind.
            KILN_VARIANT_GENERATOR: process.env["KILN_VARIANT_GENERATOR"] ?? "deterministic",
          },
        },
        {
          // The canvas, talking to the gate's own authority through the Vite dev
          // proxy. `KILN_PROXY_TARGET` is the proxy's target and is deliberately
          // NOT a VITE_ variable: the browser bundle must stay same-origin, since
          // the authority sends no CORS headers. A previous revision set
          // VITE_ROOM_WS_URL, which nothing read, so the proxy fell back to the
          // default :8787 and every assertion failed against a dead port.
          command: `pnpm --filter @kiln/web dev --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
          url: WEB_URL,
          reuseExistingServer: false,
          timeout: 120_000,
          stdout: "pipe",
          stderr: "pipe",
          cwd: "../..",
          env: {
            KILN_PROXY_TARGET: ROOM_URL,
          },
        },
      ],

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
      // The two-browser proof runs in its own project, once.
      testIgnore: /.*two-browser.*\.spec\.ts/,
    },
    {
      // W1 realtime: two independent browser contexts on one room.
      name: "chromium-second-browser",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
      testMatch: /.*two-browser.*\.spec\.ts/,
    },
  ],
});
