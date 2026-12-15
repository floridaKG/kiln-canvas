import { describe, expect, it } from 'vitest';
import { ObjectId, RevisionId, type Revision } from '@kiln/protocol';
import { fixtureSnapshot } from '../room/fixtures';
import type { CardHistory } from '../room/roomApi';
import { historyRows, restoreBase, restoreBlocker, revisionSummary } from './history';

/** The fixture's prototype card has a two-revision chain, which is enough to order. */
const PROTO = ObjectId.parse('obj_proto01');
const REV_1 = RevisionId.parse('rev_0002');
const REV_2 = RevisionId.parse('rev_0003');

function protoRevisions(): Revision[] {
  return fixtureSnapshot().revisions.filter((revision) => revision.objectId === PROTO);
}

function historyOf(headRevisionId: RevisionId | null): CardHistory {
  return { objectId: PROTO, headRevisionId, revisions: protoRevisions() };
}

describe('historyRows — the immutable timeline', () => {
  it('lists the whole chain in seq order with the server-named head', () => {
    const rows = historyRows(historyOf(REV_2));
    expect(rows.map((row) => row.seq)).toEqual([1, 2]);
    expect(rows.map((row) => row.revision.revisionId)).toEqual([REV_1, REV_2]);
    expect(rows.filter((row) => row.isHead).map((row) => row.revision.revisionId)).toEqual([REV_2]);
  });

  it('orders by seq even when the response arrives out of order', () => {
    const shuffled: CardHistory = {
      objectId: PROTO,
      headRevisionId: REV_2,
      revisions: [...protoRevisions()].reverse(),
    };
    expect(historyRows(shuffled).map((row) => row.seq)).toEqual([1, 2]);
  });

  it('offers restore on every prior revision and never on the head', () => {
    const rows = historyRows(historyOf(REV_2));
    const older = rows.find((row) => row.seq === 1);
    const head = rows.find((row) => row.seq === 2);
    expect(older?.restorable).toBe(true);
    expect(head?.restorable).toBe(false);
  });

  it('offers restore on nothing when the card has no head', () => {
    expect(historyRows(historyOf(null)).every((row) => !row.restorable)).toBe(true);
  });
});

describe('restoreBase', () => {
  it('is the head the server named, not the highest seq this client saw', () => {
    expect(restoreBase(historyOf(REV_1))).toBe(REV_1);
  });

  it('is null when the card has no revisions', () => {
    expect(restoreBase({ objectId: PROTO, headRevisionId: null, revisions: [] })).toBeNull();
  });
});

describe('restoreBlocker', () => {
  it('allows restoring a prior revision against the current head', () => {
    const history = historyOf(REV_2);
    const older = history.revisions.find((revision) => revision.revisionId === REV_1);
    if (older === undefined) throw new Error('fixture is missing rev_0002');
    expect(restoreBlocker(history, older)).toBeNull();
  });

  it('refuses to restore the head, which would append a duplicate revision', () => {
    const history = historyOf(REV_2);
    const head = history.revisions.find((revision) => revision.revisionId === REV_2);
    if (head === undefined) throw new Error('fixture is missing rev_0003');
    expect(restoreBlocker(history, head)).toBe('this revision is already the head');
  });

  it('refuses a revision that is not part of this card history', () => {
    const history = historyOf(REV_2);
    const foreign = history.revisions[0];
    if (foreign === undefined) throw new Error('fixture has no revisions');
    const impostor: Revision = { ...foreign, revisionId: RevisionId.parse('rev_9999') };
    expect(restoreBlocker(history, impostor)).toBe('this revision is not part of the card history');
  });

  it('refuses any restore on a card with no revisions', () => {
    const empty: CardHistory = { objectId: PROTO, headRevisionId: null, revisions: [] };
    const [first] = protoRevisions();
    if (first === undefined) throw new Error('fixture has no revisions');
    expect(restoreBlocker(empty, first)).toBe('this card has no revisions yet');
  });
});

describe('revisionSummary', () => {
  it('names the card type, its size and whether a human or an agent authored it', () => {
    const [first] = protoRevisions();
    if (first === undefined) throw new Error('fixture has no revisions');
    const summary = revisionSummary(first);
    expect(summary).toContain('prototype');
    expect(summary).toContain('chars of source');
    expect(summary).toContain('by human');
  });

  it('describes a brief by its checklist size rather than its source length', () => {
    const brief = fixtureSnapshot().revisions.find((revision) => revision.payload.type === 'brief');
    if (brief === undefined) throw new Error('fixture has no brief revision');
    expect(revisionSummary(brief)).toContain('checklist items');
  });

  it('describes a tasks card by its row count', () => {
    const tasks = fixtureSnapshot().revisions.find((revision) => revision.payload.type === 'tasks');
    if (tasks === undefined) throw new Error('fixture has no tasks revision');
    expect(revisionSummary(tasks)).toContain('task rows');
  });
});
