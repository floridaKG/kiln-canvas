import { describe, expect, it } from 'vitest';
import {
  CheckId,
  ObjectId,
  Revision,
  RoomId,
  SponsorId,
  type Card,
} from '@kiln/protocol';
import { bindSelection, bindingIsSendable, bindingSentence, bindingStatus, headOf } from './binding';

const objectId = ObjectId.parse('obj_00001');

const roomId = RoomId.parse('room_00001');
const ownerSponsorId = SponsorId.parse('spn_alex01');
const createdAt = '2026-02-01T10:00:00.000Z';

function prototypeCard(): Card {
  return {
    id: objectId,
    roomId,
    type: 'prototype',
    title: 'Signup — hero step',
    viewport: 'desktop',
    source: { html: '', css: '', js: '' },
    checkBar: [
      {
        kind: 'overflow',
        checkId: CheckId.parse('chk_ovf01'),
        label: 'No overflow',
        viewportWidth: 390,
        maxHorizontalOverflowPx: 0,
      },
    ],
    x: 0,
    y: 0,
    width: 560,
    height: 480,
    zIndex: 1,
    ownerSponsorId,
    createdAt,
    updatedAt: createdAt,
    lastCheckRunId: null,
  };
}

function briefCard(): Card {
  return {
    id: objectId,
    roomId,
    type: 'brief',
    title: 'Onboarding brief',
    bodyMarkdown: 'Signup is slow.',
    goals: [],
    constraints: [],
    openQuestions: [],
    x: 0,
    y: 0,
    width: 400,
    height: 360,
    zIndex: 1,
    ownerSponsorId,
    createdAt,
    updatedAt: createdAt,
  };
}

function revision(seq: number, object = objectId): Revision {
  return Revision.parse({
    revisionId: `rev_${String(seq).padStart(5, '0')}`,
    objectId: object,
    parentRevisionId: null,
    seq,
    author: { kind: 'human', sponsorId: ownerSponsorId },
    payload: {
      type: 'prototype',
      title: 't',
      viewport: 'desktop',
      source: { html: '', css: '', js: '' },
      checkBar: [
        {
          kind: 'overflow',
          checkId: 'chk_ovf01',
          label: 'No overflow',
          viewportWidth: 390,
          maxHorizontalOverflowPx: 0,
        },
      ],
    },
    createdAt,
  });
}

describe('headOf', () => {
  it('returns the highest sequence for that object only', () => {
    const other = ObjectId.parse('obj_00002');
    const head = headOf([revision(1), revision(3), revision(2), revision(9, other)], objectId);
    expect(head?.seq).toBe(3);
  });

  it('returns null when the object has no revisions', () => {
    expect(headOf([], objectId)).toBeNull();
  });
});

describe('bindSelection', () => {
  it('binds the card to its head revision at selection time', () => {
    const binding = bindSelection(prototypeCard(), [revision(1), revision(2)]);
    expect(binding?.objectId).toBe(String(objectId));
    expect(binding?.revisionSeq).toBe(2);
    expect(binding?.cardType).toBe('prototype');
  });

  it('binds with no revision when the card has none yet', () => {
    const binding = bindSelection(prototypeCard(), []);
    expect(binding?.revisionId).toBeNull();
  });

  it('binds nothing when nothing is selected', () => {
    expect(bindSelection(null, [revision(1)])).toBeNull();
  });
});

describe('bindingStatus', () => {
  it('reports no binding as none', () => {
    expect(bindingStatus(null, [revision(1)]).state).toBe('none');
  });

  it('is ready while the head is unchanged', () => {
    const status = bindingStatus(bindSelection(prototypeCard(), [revision(1)]), [revision(1)]);
    expect(status.state).toBe('bound');
    expect(bindingIsSendable(status)).toBe(true);
  });

  it('goes stale when a newer revision lands, instead of silently reusing it', () => {
    const binding = bindSelection(prototypeCard(), [revision(1)]);
    const status = bindingStatus(binding, [revision(1), revision(2)]);
    expect(status.state).toBe('stale');
    expect(bindingIsSendable(status)).toBe(false);
    if (status.state === 'stale') expect(status.head?.seq).toBe(2);
  });

  it('stays ready when the binding had no revision and one appears', () => {
    const binding = bindSelection(prototypeCard(), []);
    const status = bindingStatus(binding, [revision(1)]);
    expect(status.state).toBe('bound');
  });
});

describe('bindingSentence', () => {
  it('names the card type and revision before sending', () => {
    const status = bindingStatus(bindSelection(prototypeCard(), [revision(3)]), [revision(3)]);
    expect(bindingSentence('Proposing', status)).toBe('Proposing against Prototype · rev 3');
  });

  it('says plainly when nothing is selected', () => {
    expect(bindingSentence('Commenting', bindingStatus(null, []))).toBe('Commenting against nothing selected');
  });

  it('surfaces staleness and the new head in the same line', () => {
    const status = bindingStatus(bindSelection(prototypeCard(), [revision(1)]), [revision(1), revision(4)]);
    const sentence = bindingSentence('Proposing', status);
    expect(sentence).toContain('stale');
    expect(sentence).toContain('rev 4');
  });

  it('reads the card type for each card kind', () => {
    const status = bindingStatus(bindSelection(briefCard(), [revision(2)]), [revision(2)]);
    expect(bindingSentence('Reviewing', status)).toContain('Brief');
  });
});
