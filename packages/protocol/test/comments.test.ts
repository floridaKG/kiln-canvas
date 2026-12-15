import { describe, expect, it } from 'vitest';
import { PinComment } from '../src/index.js';
import { COMMENT_1, comment } from './fixtures.js';

describe('pin comments', () => {
  it('parses a pin comment anchored to a card revision', () => {
    const parsed = PinComment.parse(comment);
    expect(parsed.anchor.objectId).toBe('obj_0002');
    expect(parsed.anchor.revisionId).toBe('rev_0002');
  });

  it('parses a threaded reply', () => {
    const reply = PinComment.parse({ ...comment, id: 'cmt_0002', parentCommentId: COMMENT_1 });
    expect(reply.parentCommentId).toBe(COMMENT_1);
  });

  it('rejects a pin with a non-finite coordinate', () => {
    expect(
      PinComment.safeParse({ ...comment, anchor: { ...comment.anchor, x: Number.NaN } }).success,
    ).toBe(false);
  });

  it('rejects an empty comment body', () => {
    expect(PinComment.safeParse({ ...comment, body: '' }).success).toBe(false);
  });

  it('parses a pin whose anchor carries a DOM selector', () => {
    const anchored = PinComment.parse({
      ...comment,
      anchor: { ...comment.anchor, selector: '#checkout .pay-button' },
    });
    expect(anchored.anchor.selector).toBe('#checkout .pay-button');
  });

  it('parses an anchor with no selector, which is what every old client sends', () => {
    expect(PinComment.safeParse(comment).success).toBe(true);
    expect(PinComment.parse({ ...comment, anchor: { ...comment.anchor, selector: null } }).anchor
      .selector).toBeNull();
  });

  it('rejects a selector longer than 500 characters', () => {
    expect(
      PinComment.safeParse({
        ...comment,
        anchor: { ...comment.anchor, selector: 'a'.repeat(501) },
      }).success,
    ).toBe(false);
  });
});
