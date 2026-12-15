import { describe, expect, it } from 'vitest';
import { AutoresearchLoop, Trial, TrialOutcome, Variant } from '../src/index.js';
import { REV_3, TRIAL_1, keptTrial, loop, variant } from './fixtures.js';

describe('autoresearch loops', () => {
  it('parses a loop, a variant and a kept trial that names its revision', () => {
    const parsedLoop = AutoresearchLoop.parse(loop);
    const parsedVariant = Variant.parse(variant);
    const parsedTrial = Trial.parse(keptTrial);

    expect(parsedLoop.suiteId).toBe('sut_0001');
    expect(parsedVariant.params).toEqual({
      heroPadding: 12,
      headline: 'Welcome aboard',
      stacked: true,
    });
    expect(parsedTrial.outcome).toEqual({ outcome: 'keep', producedRevisionId: REV_3 });
  });

  it('rejects a keep outcome that does not name the revision it produced', () => {
    expect(TrialOutcome.safeParse({ outcome: 'keep' }).success).toBe(false);
  });

  it('parses a discard outcome', () => {
    const discarded = Trial.parse({ ...keptTrial, id: TRIAL_1, outcome: { outcome: 'discard' } });
    expect(discarded.outcome.outcome).toBe('discard');
  });

  it('rejects a variant that is not bound to a revision', () => {
    expect(Variant.safeParse({ ...variant, revisionId: undefined }).success).toBe(false);
  });

  it('rejects a variant param that is not a scalar', () => {
    expect(Variant.safeParse({ ...variant, params: { heroPadding: { nested: 1 } } }).success).toBe(
      false,
    );
  });
});
