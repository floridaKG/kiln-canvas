import { describe, expect, it } from 'vitest';
import {
  AutoresearchLoop,
  Trial,
  TrialOutcome,
  Variant,
  VariantDirection,
} from '../src/index.js';
import {
  REV_3,
  TRIAL_1,
  VARIANT_1,
  childVariant,
  keptTrial,
  loop,
  variant,
} from './fixtures.js';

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

  it('carries the best score and the variant that produced it on the loop', () => {
    const parsed = AutoresearchLoop.parse(loop);
    expect(parsed.bestScore).toBe(0.92);
    expect(parsed.bestVariantId).toBe(VARIANT_1);

    // A loop that has measured nothing yet is honestly null, not zero.
    const fresh = AutoresearchLoop.parse({ ...loop, bestScore: null, bestVariantId: null });
    expect(fresh.bestScore).toBeNull();
    expect(fresh.bestVariantId).toBeNull();
  });

  it('rejects a loop status outside the enum', () => {
    expect(AutoresearchLoop.safeParse({ ...loop, status: 'paused' }).success).toBe(false);
  });

  it('records how a variant was proposed and where it sits in the tree', () => {
    const root = Variant.parse(variant);
    expect(root.parentVariantId).toBeNull();
    expect(root.direction).toEqual({
      label: 'tight-hero',
      rationale: 'the hero at 320px clears the 390px viewport',
    });

    const child = Variant.parse(childVariant);
    expect(child.parentVariantId).toBe(VARIANT_1);
    expect(child.direction.rationale).toBeNull();
  });

  it('rejects a variant that is its own parent', () => {
    expect(Variant.safeParse({ ...variant, parentVariantId: variant.id }).success).toBe(false);
  });

  it('rejects a variant with no direction and a direction with no label', () => {
    expect(Variant.safeParse({ ...variant, direction: undefined }).success).toBe(false);
    expect(VariantDirection.safeParse({ label: '', rationale: null }).success).toBe(false);
    expect(VariantDirection.safeParse({ label: 'tight-hero' }).success).toBe(false);
  });

  it('rejects a keep outcome that does not name the revision it produced', () => {
    expect(TrialOutcome.safeParse({ outcome: 'keep' }).success).toBe(false);
  });

  it('parses a discard outcome', () => {
    const discarded = Trial.parse({ ...keptTrial, id: TRIAL_1, outcome: { outcome: 'discard' } });
    expect(discarded.outcome.outcome).toBe('discard');
  });

  it('carries the delta a trial was measured against, including a regression', () => {
    expect(Trial.parse(keptTrial).scoreDelta).toBe(0.25);
    // A variant that scores below its reference is a real regression, not an error.
    const regressed = Trial.parse({ ...keptTrial, scoreDelta: -0.4 });
    expect(regressed.scoreDelta).toBe(-0.4);
    // An unmeasured delta is representable, a non-finite one is not.
    expect(Trial.parse({ ...keptTrial, scoreDelta: null }).scoreDelta).toBeNull();
    expect(Trial.safeParse({ ...keptTrial, scoreDelta: Number.POSITIVE_INFINITY }).success).toBe(
      false,
    );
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
