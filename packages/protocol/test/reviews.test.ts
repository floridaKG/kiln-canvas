import { describe, expect, it } from 'vitest';
import { ReviewRequest } from '../src/index.js';
import { LATER, review } from './fixtures.js';

describe('review requests', () => {
  it('parses a changes_suggested review with severity-ranked findings', () => {
    const parsed = ReviewRequest.parse(review);
    expect(parsed.verdict).toBe('changes_suggested');
    expect(parsed.findings[0]?.severity).toBe('blocking');
  });

  it('parses a pending review with no decision time', () => {
    const parsed = ReviewRequest.parse({
      ...review,
      verdict: 'pending',
      findings: [],
      decidedAt: null,
    });
    expect(parsed.decidedAt).toBeNull();
  });

  it('rejects an approved review without decidedAt', () => {
    expect(
      ReviewRequest.safeParse({ ...review, verdict: 'approved', decidedAt: null }).success,
    ).toBe(false);
  });

  it('rejects an unknown verdict', () => {
    expect(ReviewRequest.safeParse({ ...review, verdict: 'lgtm', decidedAt: LATER }).success).toBe(
      false,
    );
  });

  it('rejects a finding severity outside the vocabulary', () => {
    expect(
      ReviewRequest.safeParse({
        ...review,
        findings: [{ severity: 'catastrophic', message: 'everything is broken' }],
      }).success,
    ).toBe(false);
  });
});
