import type { CheckId, LiveCheck, PrototypeSource } from '@kiln/protocol';
import { describe, expect, it } from 'vitest';
import { evaluateChecks } from '../src/checks/evaluator.ts';

function checkId(value: string): CheckId {
  return `chk_${value}` as CheckId;
}

const source: PrototypeSource = {
  html: [
    '<main id="app">',
    '  <h1 id="title">Welcome aboard</h1>',
    '  <button id="cta">Get started</button>',
    '  <img id="hero" src="hero.png" alt="A welcoming hero">',
    '  <img id="logo" src="logo.png">',
    '  <ul><li class="row">one</li><li class="row">two</li></ul>',
    '</main>',
  ].join('\n'),
  css: [
    '#app { width: 500px; }',
    '#cta { color: #888888; background-color: #ffffff; }',
    '#title { color: #000000; background-color: #ffffff; }',
  ].join('\n'),
  js: 'console.error("boom");',
};

function evaluate(checks: LiveCheck[]) {
  return evaluateChecks(source, checks);
}

describe('static check evaluator', () => {
  it('counts console.error calls in the script and inline scripts', () => {
    const [failing] = evaluate([
      { kind: 'console-error', checkId: checkId('console1'), label: 'No console errors', maxErrors: 0 },
    ]);
    expect(failing?.status).toBe('failed');
    expect(failing?.detail).toContain('1 console.error');

    const withInline: PrototypeSource = {
      ...source,
      js: '',
      html: `${source.html}<script>console.error("inline");</script>`,
    };
    const [inline] = evaluateChecks(withInline, [
      { kind: 'console-error', checkId: checkId('console2'), label: 'No console errors', maxErrors: 0 },
    ]);
    expect(inline?.status).toBe('failed');
  });

  it('measures declared fixed widths against the viewport', () => {
    const [strict, lenient] = evaluate([
      {
        kind: 'overflow',
        checkId: checkId('overflow1'),
        label: 'No scroll at 390px',
        viewportWidth: 390,
        maxHorizontalOverflowPx: 0,
      },
      {
        kind: 'overflow',
        checkId: checkId('overflow2'),
        label: 'No scroll at 390px',
        viewportWidth: 390,
        maxHorizontalOverflowPx: 200,
      },
    ]);
    expect(strict?.status).toBe('failed');
    expect(strict?.detail).toContain('110px');
    expect(lenient?.status).toBe('passed');
  });

  it('computes WCAG contrast for a resolved colour pair and skips unresolved ones', () => {
    const [low, high, unresolved] = evaluate([
      { kind: 'contrast', checkId: checkId('contrast1'), label: 'CTA contrast', selector: '#cta', minRatio: 4.5 },
      { kind: 'contrast', checkId: checkId('contrast2'), label: 'Title contrast', selector: '#title', minRatio: 4.5 },
      { kind: 'contrast', checkId: checkId('contrast3'), label: 'Logo contrast', selector: '#logo', minRatio: 4.5 },
    ]);
    expect(low?.status).toBe('failed');
    expect(low?.detail).toContain('3.54:1');
    expect(high?.status).toBe('passed');
    expect(high?.detail).toContain('21.00:1');
    expect(unresolved?.status).toBe('skipped');
  });

  it('counts the a11y violations it can prove statically', () => {
    const [strict, lenient] = evaluate([
      { kind: 'a11y', checkId: checkId('a11y1'), label: 'Accessible document', selector: '#app', maxViolations: 0 },
      { kind: 'a11y', checkId: checkId('a11y2'), label: 'Accessible document', selector: '#app', maxViolations: 1 },
    ]);
    expect(strict?.status).toBe('failed');
    expect(strict?.detail).toContain('1 violation');
    expect(lenient?.status).toBe('passed');
  });

  it('answers every dom assertion kind', () => {
    const results = evaluate([
      { kind: 'dom-assertion', checkId: checkId('dom1'), label: 'CTA', selector: '#cta', assertion: 'exists' },
      { kind: 'dom-assertion', checkId: checkId('dom2'), label: 'No footer', selector: '#footer', assertion: 'not-exists' },
      {
        kind: 'dom-assertion',
        checkId: checkId('dom3'),
        label: 'Title copy',
        selector: '#title',
        assertion: 'text-equals',
        expected: 'Welcome aboard',
      },
      {
        kind: 'dom-assertion',
        checkId: checkId('dom4'),
        label: 'Two rows',
        selector: '.row',
        assertion: 'count-at-least',
        expected: '2',
      },
      {
        kind: 'dom-assertion',
        checkId: checkId('dom5'),
        label: 'Wrong copy',
        selector: '#title',
        assertion: 'text-equals',
        expected: 'Something else',
      },
    ]);
    expect(results.map((result) => result.status)).toEqual([
      'passed',
      'passed',
      'passed',
      'passed',
      'failed',
    ]);
  });

  it('reports skipped rather than guessing for a selector it cannot resolve', () => {
    const [result] = evaluate([
      {
        kind: 'dom-assertion',
        checkId: checkId('dom6'),
        label: 'Pseudo selector',
        selector: '.row:first-child',
        assertion: 'exists',
      },
    ]);
    expect(result?.status).toBe('skipped');
    expect(result?.detail).toContain('not statically resolvable');
  });

  it('is deterministic across repeated evaluation', () => {
    const checks: LiveCheck[] = [
      { kind: 'console-error', checkId: checkId('det1'), label: 'No console errors', maxErrors: 0 },
      {
        kind: 'overflow',
        checkId: checkId('det2'),
        label: 'No scroll',
        viewportWidth: 390,
        maxHorizontalOverflowPx: 0,
      },
    ];
    expect(evaluate(checks)).toEqual(evaluate(checks));
  });
});
