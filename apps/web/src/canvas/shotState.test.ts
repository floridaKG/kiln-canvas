import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveShotState, shotRequestFor } from './shotState';

/**
 * The evidence panel's two honest states, and the guards that keep them.
 *
 * There is no jsdom in this package (vitest runs `environment: 'node'`), so the
 * state machine is a pure function and these tests drive it directly. The render
 * guard at the bottom fails if the panel ever turns a missing shot into a broken
 * image or fetches one without the bearer header.
 */
const evidencePath = readFileSync(fileURLToPath(new URL('./VariantEvidence.tsx', import.meta.url)), 'utf8');
const apiPath = readFileSync(fileURLToPath(new URL('../room/roomApi.ts', import.meta.url)), 'utf8');

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('a variant with no screenshot renders the not-captured state', () => {
  it('resolves null bytes to not-captured, naming the viewport', () => {
    const state = resolveShotState(null, 'mobile');
    expect(state.kind).toBe('not-captured');
    expect(state.kind === 'not-captured' ? state.reason : '').toMatch(/no mobile screenshot/i);
  });

  it('resolves real bytes to a ready state with a url', () => {
    const state = resolveShotState({ blob: true }, 'desktop', () => 'blob:kiln-1');
    expect(state).toEqual({ kind: 'ready', url: 'blob:kiln-1' });
  });

  it('treats a refusal as its own message, never as a missing picture', () => {
    const state = resolveShotState(new Error('revoke this agent: forbidden'), 'desktop');
    expect(state.kind).toBe('not-captured');
    expect(state.kind === 'not-captured' ? state.reason : '').toMatch(/forbidden/);
  });

  it('offers no shot request when the tab has no measured revision', () => {
    expect(shotRequestFor(null, 'obj_1', () => Promise.resolve(null))).toBeNull();
  });

  it('offers a request for the revision the run measured', () => {
    const request = shotRequestFor('rev_kept', 'obj_1', () => Promise.resolve(null));
    expect(request).not.toBeNull();
    expect(request?.viewport).toBe('desktop');
  });
});

describe('the panel never renders a missing shot as a broken image', () => {
  it('renders the img only in the ready branch', () => {
    const source = code(evidencePath);
    // The three states are a ternary chain; the <img> must sit in the last arm,
    // which is reached only when the state is 'ready'.
    const notCapturedAt = source.indexOf('state.kind === \'not-captured\'');
    const readyAt = source.indexOf(": (\n          <img");
    const imgAt = source.indexOf('<img');
    expect(imgAt).toBeGreaterThan(-1);
    expect(readyAt).toBeGreaterThan(-1);
    expect(imgAt).toBeGreaterThan(notCapturedAt);
    // And the img element itself is only ever the ready arm's element.
    expect(source.slice(imgAt, imgAt + 40)).toMatch(/<img\s+data-shot-state="ready"/);
  });

  it('states not-captured explicitly, with its own marker', () => {
    expect(code(evidencePath)).toMatch(/data-shot-state="not-captured"/);
    expect(code(evidencePath)).toMatch(/Not captured\./);
  });

  it('fetches the shot with a bearer header and never a token in the url', () => {
    const source = code(apiPath);
    const start = source.indexOf('async screenshot(');
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, source.indexOf('\n  }', start));
    expect(body).toMatch(/authorization: `Bearer \$\{this\.token\}`/);
    expect(body).toMatch(/response\.status === 404\) return null/);
    expect(body).not.toMatch(/[?&]token=/);
  });

  it('shows a failed check’s captured text rather than a bare marker', () => {
    expect(code(evidencePath)).toMatch(/receipt\.detail/);
    expect(code(evidencePath)).toMatch(/whitespace-pre-wrap/);
  });
});
