import { defineConfig } from 'vitest/config';

/**
 * Every test here boots a real HTTP server, a fresh SQLite file and real esbuild
 * compiles, so one test costs ~0.2-2s when the machine is idle and several seconds
 * when it is busy. Vitest's 5s default turned that into flaky timeouts as soon as two
 * gates ran at once (measured solo: 214/214 pass in 28.5s, slowest normal test 1.98s;
 * the same file timed out at 5s under four concurrent jobs). The budgets below are
 * sized from that measurement, not from vitest's default: 10x the slowest idle test for
 * a test, and room for a `beforeEach` that boots a server while the machine is loaded.
 */
export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 20_000,
    hookTimeout: 30_000,
    reporters: ['default'],
  },
});
