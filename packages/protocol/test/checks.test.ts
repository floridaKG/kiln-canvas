import { describe, expect, it } from 'vitest';
import { CheckRun, CheckSuite, LiveCheck } from '../src/index.js';
import { CHK_1, checkRun, checkSuite, prototypeContent } from './fixtures.js';

describe('live check bar', () => {
  it('parses a check bar, its persisted suite and a run', () => {
    const suite = CheckSuite.parse(checkSuite);
    const run = CheckRun.parse(checkRun);

    expect(suite.checks.map((check) => check.kind)).toEqual(['console-error', 'overflow']);
    expect(run.results).toHaveLength(2);
    expect(run.status).toBe('passed');
  });

  it('rejects a contrast check without its ratio threshold', () => {
    expect(
      LiveCheck.safeParse({ kind: 'contrast', checkId: CHK_1, label: 'CTA contrast', selector: '#cta' })
        .success,
    ).toBe(false);
  });

  it('rejects a check kind outside the bar vocabulary', () => {
    expect(
      LiveCheck.safeParse({ kind: 'lighthouse', checkId: CHK_1, label: 'Lighthouse' }).success,
    ).toBe(false);
  });

  it('rejects a check bar with no checks', () => {
    expect(CheckSuite.safeParse({ ...checkSuite, checks: [] }).success).toBe(false);
    expect(prototypeContent.checkBar).not.toHaveLength(0);
  });
});
