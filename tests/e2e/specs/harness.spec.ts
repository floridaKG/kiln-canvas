import { expect, test } from "@playwright/test";

/**
 * Harness proof: the browser really launches and really executes page JS.
 *
 * This spec needs no Kiln server. It exists so a red result here means "the E2E
 * harness is broken", never "the product is broken".
 */
test.describe("e2e harness", () => {
  test("launches Chromium and runs page JavaScript", async ({ page }) => {
    await page.goto("about:blank");
    await page.setContent(`<!doctype html>
      <html>
        <body>
          <main id="app"><button id="ping">ping</button><output id="out"></output></main>
          <script>
            document.getElementById("ping").addEventListener("click", () => {
              document.getElementById("out").textContent = "pong:" + (1 + 1);
            });
          </script>
        </body>
      </html>`);

    await expect(page.locator("#out")).toHaveText("");
    await page.locator("#ping").click();
    await expect(page.locator("#out")).toHaveText("pong:2");

    const userAgent = await page.evaluate(() => navigator.userAgent);
    expect(userAgent).toMatch(/Chrome\/\d+/);
    // Playwright drives a real, instrumented browser, not a stub.
    expect(await page.evaluate(() => navigator.webdriver)).toBe(true);
  });

  test("runs two independent browser contexts in one spec", async ({ browser }) => {
    const first = await browser.newContext();
    const second = await browser.newContext();
    const pageA = await first.newPage();
    const pageB = await second.newPage();

    await pageA.setContent("<title>a</title><div id='who'>alpha</div>");
    await pageB.setContent("<title>b</title><div id='who'>beta</div>");

    await expect(pageA.locator("#who")).toHaveText("alpha");
    await expect(pageB.locator("#who")).toHaveText("beta");

    await first.close();
    await second.close();
  });
});
