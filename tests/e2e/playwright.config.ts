import { defineConfig, devices } from "@playwright/test";

/**
 * Kiln E2E configuration (W1/W2 suites).
 *
 * Browsers come from `PLAYWRIGHT_BROWSERS_PATH` (set in the environment by the
 * operator, e.g. a shared Playwright cache directory). Never hardcode a browser
 * path here: the public repo must not carry local filesystem paths.
 *
 * Targets are supplied by environment so the same suite runs against a local
 * dev server, a preview build, or the deployed judge demo:
 *
 *   KILN_WEB_URL          default http://127.0.0.1:5173   (apps/web)
 *   KILN_MCP_HTTP_URL     optional                         (apps/mcp-server /mcp)
 *   KILN_MCP_TOKEN        optional sponsor token for the MCP handshake spec
 *
 * Run: pnpm --dir tests/e2e test
 */

const WEB_URL = process.env["KILN_WEB_URL"] ?? "http://127.0.0.1:5173";

export default defineConfig({
  testDir: "./specs",
  outputDir: "./test-results",
  fullyParallel: true,
  forbidOnly: Boolean(process.env["CI"]),
  retries: process.env["CI"] ? 1 : 0,
  workers: process.env["CI"] ? 2 : undefined,
  reporter: process.env["CI"]
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : [["list"]],

  timeout: 30_000,
  expect: { timeout: 5_000 },

  use: {
    baseURL: WEB_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
  },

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
      // W1 negative proofs: two independent browser contexts on one room.
      name: "chromium-second-browser",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } },
      testMatch: /.*two-browser.*\.spec\.ts/,
    },
  ],
});
