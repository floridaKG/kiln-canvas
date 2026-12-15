import { describe, expect, it } from 'vitest';
import { CherryPickRequest } from '../src/index.js';
import { REV_4, alexAgent, cherryPick, mayaHuman } from './fixtures.js';

describe('cherry-pick merges', () => {
  it('parses a ready cherry-pick with element and section parts', () => {
    const parsed = CherryPickRequest.parse({
      ...cherryPick,
      parts: [
        { selector: '#hero', granularity: 'section', label: 'hero copy' },
        { selector: '#cta', granularity: 'element' },
      ],
    });
    expect(parsed.parts.map((part) => part.granularity)).toEqual(['section', 'element']);
    expect(parsed.status).toBe('ready');
  });

  it('rejects an accepted merge without the accepting human and candidate revision', () => {
    expect(CherryPickRequest.safeParse({ ...cherryPick, status: 'accepted' }).success).toBe(false);
  });

  it('rejects an agent as the accepting human', () => {
    expect(
      CherryPickRequest.safeParse({
        ...cherryPick,
        status: 'accepted',
        candidateRevisionId: REV_4,
        acceptedBy: alexAgent,
      }).success,
    ).toBe(false);
  });

  it('accepts a human-accepted merge with its candidate revision', () => {
    const parsed = CherryPickRequest.parse({
      ...cherryPick,
      status: 'accepted',
      candidateRevisionId: REV_4,
      acceptedBy: mayaHuman,
    });
    expect(parsed.acceptedBy?.kind).toBe('human');
  });

  it('rejects a merge onto the same card', () => {
    expect(
      CherryPickRequest.safeParse({ ...cherryPick, targetObjectId: cherryPick.sourceObjectId }).success,
    ).toBe(false);
  });
});
