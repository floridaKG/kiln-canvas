import type { CheckStatus, LiveCheck, PrototypeSource } from '@kiln/protocol';
import type { CheckOutcome } from './evaluator.ts';
import { chromium, type Browser, type BrowserContext, type ConsoleMessage } from 'playwright-core';

/**
 * The Tier-2 evaluator: the checks that can only be answered by running the mockup in a
 * real browser. The in-process evaluator reads the source and guesses; this one loads
 * it in headless Chromium, captures what the page actually logged, measures real layout
 * and takes the two screenshots a judge compares.
 *
 * It is behind the same seam the loop surface already uses (`CheckOutcome` per check),
 * so a trial records exactly the same `CheckRun` shape either way and nothing above the
 * seam knows which evaluator measured it.
 */

export type ScreenshotViewport = 'desktop' | 'mobile';

export const SCREENSHOT_VIEWPORTS: Readonly<Record<ScreenshotViewport, { width: number; height: number }>> = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 390, height: 844 },
};

/** A shot that was taken and is small enough to keep. */
export type VisualScreenshot = {
  readonly viewport: ScreenshotViewport;
  readonly contentType: 'image/png';
  readonly width: number;
  readonly height: number;
  readonly bytes: Buffer;
};

/** One browser evaluation: the check outcomes, what the page logged, and the shots. */
export type VisualResult = {
  readonly outcomes: readonly CheckOutcome[];
  readonly consoleErrors: readonly string[];
  readonly screenshots: readonly VisualScreenshot[];
  /** Shots that were taken but exceeded the storage bound, so they were not kept. */
  readonly omitted: readonly { readonly viewport: ScreenshotViewport; readonly bytes: number }[];
  readonly timedOut: boolean;
  readonly durationMs: number;
};

export type VisualEvaluationRequest = {
  readonly source: PrototypeSource;
  readonly checks: readonly LiveCheck[];
  /** A hard bound on the whole evaluation, so a hanging mockup cannot hang a race. */
  readonly timeoutMs?: number;
};

/** The seam: anything that can answer these checks for one candidate source. */
export type VisualEvaluator = {
  evaluate(request: VisualEvaluationRequest): Promise<VisualResult>;
};

/** Two megabytes of PNG is already a very detailed mockup; more is not a screenshot. */
export const MAX_SCREENSHOT_BYTES = 2 * 1024 * 1024;

const DEFAULT_TIMEOUT_MS = 15_000;

/** The document the browser loads: the candidate's markup, style and script, nothing else. */
export function documentFor(source: PrototypeSource): string {
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style>${source.css}</style>`,
    '</head><body>',
    source.html,
    `<script>${source.js}</script>`,
    '</body></html>',
  ].join('');
}

function outcome(checkId: LiveCheck['checkId'], status: CheckStatus, detail: string): CheckOutcome {
  return { checkId, status, detail: detail.slice(0, 1000) };
}

/**
 * Headless Chromium, one browser for the process and a fresh context per candidate: a
 * page cannot leak state, storage or a hanging script into the next measurement.
 */
export class PlaywrightVisualEvaluator implements VisualEvaluator {
  private browser: Promise<Browser> | null = null;

  private async browserInstance(): Promise<Browser> {
    if (this.browser === null) {
      // Held in a local so the narrowing survives the failure handler below: reading
      // `this.browser` inside the callback would widen it back to `| null`.
      const launching = chromium.launch({
        headless: true,
        // The buildathon hosts run as root in a container without a sandbox namespace.
        args: ['--no-sandbox', '--disable-dev-shm-usage'],
      });
      this.browser = launching;
      // A failed launch must not poison the process: the next call tries again.
      launching.catch(() => {
        this.browser = null;
      });
    }
    return this.browser;
  }

  async close(): Promise<void> {
    const browser = this.browser;
    this.browser = null;
    if (browser !== null) {
      const instance = await browser.catch(() => null);
      await instance?.close().catch(() => undefined);
    }
  }

  async evaluate(request: VisualEvaluationRequest): Promise<VisualResult> {
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const startedAt = performance.now();
    const context = await (await this.browserInstance()).newContext({
      viewport: SCREENSHOT_VIEWPORTS.desktop,
      deviceScaleFactor: 1,
    });
    try {
      const measured = await Promise.race([
        this.measure(context, request),
        new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), timeoutMs)),
      ]).catch((error: unknown) => ({ failed: error }) as const);
      if (typeof measured === 'object' && 'failed' in measured) {
        const failure = measured.failed;
        // A page that never fired `load` is the same verdict as one that never returned:
        // it did not settle inside the budget, so nothing about it was measurable.
        const reason = failure instanceof Error ? failure.message.split('\n')[0] ?? '' : '';
        if (/Timeout .* exceeded/i.test(reason)) {
          return {
            outcomes: request.checks.map((check) =>
              outcome(
                check.checkId,
                'failed',
                `the prototype did not settle within ${timeoutMs}ms, so ${check.label} was not measurable`,
              ),
            ),
            consoleErrors: [],
            screenshots: [],
            omitted: [],
            timedOut: true,
            durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
          };
        }
        // A browser that crashed, a page that never fired `load`, a protocol error: the
        // candidate is not measurable, so every check fails and the race records a
        // failed trial instead of a 500.
        return {
          outcomes: request.checks.map((check) =>
            outcome(
              check.checkId,
              'failed',
              `the browser could not measure this candidate (${reason.slice(0, 200)}), so ${check.label} was not measurable`,
            ),
          ),
          consoleErrors: [],
          screenshots: [],
          omitted: [],
          timedOut: false,
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        };
      }
      if (measured === 'timeout') {
        return {
          // A candidate that never settled is not evidence of anything: every check
          // fails, and the trial records a failed run rather than hanging the race.
          outcomes: request.checks.map((check) =>
            outcome(
              check.checkId,
              'failed',
              `the prototype did not settle within ${timeoutMs}ms, so ${check.label} was not measurable`,
            ),
          ),
          consoleErrors: [],
          screenshots: [],
          omitted: [],
          timedOut: true,
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
        };
      }
      return {
        ...measured,
        timedOut: false,
        durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
      };
    } finally {
      // Closing the context is what actually stops a runaway script; a context that will
      // not close means the browser itself is wedged, so it is replaced.
      const closed = await context.close().then(
        () => true,
        () => false,
      );
      if (!closed) await this.close();
    }
  }

  private async measure(
    context: BrowserContext,
    request: VisualEvaluationRequest,
  ): Promise<Omit<VisualResult, 'timedOut' | 'durationMs'>> {
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    page.on('console', (message: ConsoleMessage) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error: Error) => consoleErrors.push(error.message));

    // The page load gets the caller's budget minus a margin, so a mockup whose script
    // never returns is cut by the hard timeout below rather than by Playwright's own
    // 30s default.
    await page.setContent(documentFor(request.source), {
      waitUntil: 'load',
      timeout: Math.max(500, (request.timeoutMs ?? DEFAULT_TIMEOUT_MS) - 500),
    });
    // Let effects and layout settle, but never wait on a timer the mockup owns.
    await page.evaluate('new Promise((resolve) => requestAnimationFrame(() => resolve()))');

    const overflowAt = async (width: number): Promise<number> => {
      await page.setViewportSize({ width, height: SCREENSHOT_VIEWPORTS.desktop.height });
      return Number(
        await page.evaluate(
          'Math.max(0, document.documentElement.scrollWidth - window.innerWidth)',
        ),
      );
    };
    const desktopOverflow = await overflowAt(SCREENSHOT_VIEWPORTS.desktop.width);
    const mobileOverflow = await overflowAt(SCREENSHOT_VIEWPORTS.mobile.width);

    const outcomes: CheckOutcome[] = request.checks.map((check) => {
      switch (check.kind) {
        case 'console-error': {
          const count = consoleErrors.length;
          return outcome(
            check.checkId,
            count <= check.maxErrors ? 'passed' : 'failed',
            `${count} console/page error(s) in the browser, max ${check.maxErrors}${
              count === 0 ? '' : `: ${consoleErrors.slice(0, 5).join(' | ')}`
            }`,
          );
        }
        case 'overflow': {
          // The real measurement: the widest the document got against the viewport the
          // check names. A 390px check reads the mobile pass, anything wider the desktop.
          const mobile = check.viewportWidth <= 480;
          const measured = mobile ? mobileOverflow : desktopOverflow;
          return outcome(
            check.checkId,
            measured <= check.maxHorizontalOverflowPx ? 'passed' : 'failed',
            `${measured}px horizontal overflow at ${check.viewportWidth}px in the browser, max ${check.maxHorizontalOverflowPx}px`,
          );
        }
        default:
          return outcome(
            check.checkId,
            'skipped',
            `${check.kind} is not measured by the browser evaluator yet`,
          );
      }
    });

    const screenshots: VisualScreenshot[] = [];
    const omitted: { viewport: ScreenshotViewport; bytes: number }[] = [];
    for (const viewport of ['desktop', 'mobile'] as const) {
      const size = SCREENSHOT_VIEWPORTS[viewport];
      await page.setViewportSize(size);
      const bytes = await page.screenshot({ type: 'png', fullPage: false });
      if (bytes.byteLength > MAX_SCREENSHOT_BYTES) {
        omitted.push({ viewport, bytes: bytes.byteLength });
        continue;
      }
      screenshots.push({
        viewport,
        contentType: 'image/png',
        width: size.width,
        height: size.height,
        bytes,
      });
    }
    return { outcomes, consoleErrors, screenshots, omitted };
  }
}

/**
 * The evaluator a deployment gets: the browser when asked for it, otherwise nothing.
 * Selecting it is a configuration decision (`KILN_CHECK_EVALUATOR=visual`), so a gate
 * that has no Chromium still measures deterministically.
 */
export function visualEvaluatorFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): VisualEvaluator | null {
  return env['KILN_CHECK_EVALUATOR']?.trim() === 'visual' ? new PlaywrightVisualEvaluator() : null;
}
