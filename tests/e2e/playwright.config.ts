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
 * The W1 exit gate boots the **real** services rather than faking them:
 *
 *   :8890  apps/server        room authority (REST + WS + SQLite in a temp dir)
 *   :8891  apps/mcp-server    standalone Streamable HTTP adapter, introspecting
 *                             tokens against :8790 (until L04b mounts /mcp inside
 *                             the authority itself — then point KILN_MCP_HTTP_URL
 *                             at http://127.0.0.1:8890/mcp and drop the second
 *                             webServer entry)
 *
 * Targets are supplied by environment so the same suite runs against a local dev
 * server, a preview build, or the deployed judge demo:
 *
 *   KILN_ROOM_URL         default http://127.0.0.1:8890   (apps/server)
 *   KILN_MCP_HTTP_URL     default http://127.0.0.1:8891/mcp
 *   KILN_WEB_URL          default http://127.0.0.1:5173   (apps/web; W1 realtime)
 *   KILN_E2E_SKIP_SERVERS=1  do not boot anything (probe externally running ones)
 *
 * Run: pnpm --dir tests/e2e test
 */

const ROOM_PORT = Number(process.env["KILN_ROOM_PORT"] ?? 8890);
const MCP_PORT = Number(process.env["KILN_MCP_PORT"] ?? 8891);

export const ROOM_URL = process.env["KILN_ROOM_URL"] ?? `http://127.0.0.1:${ROOM_PORT}`;
export const MCP_URL = process.env["KILN_MCP_HTTP_URL"] ?? `http://127.0.0.1:${MCP_PORT}/mcp`;
const WEB_URL = process.env["KILN_WEB_URL"] ?? "http://127.0.0.1:5173";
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

  timeout: 45_000,
  expect: { timeout: 10_000 },

  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    extraHTTPHeaders: {},
  },

  webServer: SKIP_SERVERS
    ? undefined
    : [
        {
          // The room authority: real REST, real WebSocket, real SQLite.
          command: `node ../../apps/server/src/main.ts`,
          url: `http://127.0.0.1:${ROOM_PORT}/rooms/room_probe0001`,
          reuseExistingServer: !process.env["CI"],
          timeout: 60_000,
          stdout: "pipe",
          stderr: "pipe",
          env: {
            PORT: String(ROOM_PORT),
            HOST: "127.0.0.1",
            KILN_DB: dbPath,
          },
        },
        {
          // The MCP adapter, built from this branch and verifying tokens against
          // the authority above (production tokens are opaque, so it introspects).
          command:
            "pnpm --dir ../.. --filter @kiln/mcp-server build && node ../../apps/mcp-server/dist/src/bin/http.js",
          url: `http://127.0.0.1:${MCP_PORT}/healthz`,
          reuseExistingServer: !process.env["CI"],
          timeout: 120_000,
          stdout: "pipe",
          stderr: "pipe",
          env: {
            KILN_SERVER_URL: ROOM_URL,
            KILN_MCP_HTTP_HOST: "127.0.0.1",
            KILN_MCP_HTTP_PORT: String(MCP_PORT),
            KILN_MCP_HTTP_PATH: "/mcp",
            KILN_MCP_TOKEN_VERIFY: "introspect",
          },
        },
      ],

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
    {
      // The prototype card has a Desktop/Mobile toggle; this project proves the
      // mobile viewport renders the same room.
      name: "chromium-mobile",
      use: { ...devices["Pixel 7"] },
      testMatch: /.*mobile.*\.spec\.ts/,
    },
    {
      // W1 realtime: two independent browser contexts on one room.
      name: "chromium-second-browser",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
      testMatch: /.*two-browser.*\.spec\.ts/,
    },
  ],
});
