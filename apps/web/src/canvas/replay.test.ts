import { describe, expect, it } from 'vitest';
import { ObjectId, SharedRevisionPayload } from '@kiln/protocol';
import { fixtureSnapshot } from '../room/fixtures';
import {
  clampReplaySeq,
  readOnlyActions,
  replayCompileFor,
  replayHeadRevision,
  replayParse,
  replayRange,
  replayStoreSnapshot,
  scrubLabel,
} from './replay';

describe('replayRange — the scrubber range', () => {
  it('replays rev 1 through the room head', () => {
    expect(replayRange(12)).toEqual({ min: 1, max: 12 });
  });

  it('never inverts for an empty or negative head', () => {
    expect(replayRange(0)).toEqual({ min: 0, max: 0 });
    expect(replayRange(-4)).toEqual({ min: 0, max: 0 });
  });

  it('truncates a fractional head', () => {
    expect(replayRange(3.9)).toEqual({ min: 1, max: 3 });
  });
});

describe('clampReplaySeq — an integer sequence inside the range', () => {
  it('clamps below and above the bounds', () => {
    expect(clampReplaySeq(0, 12)).toBe(1);
    expect(clampReplaySeq(-5, 12)).toBe(1);
    expect(clampReplaySeq(99, 12)).toBe(12);
  });

  it('truncates a fractional sequence', () => {
    expect(clampReplaySeq(5.7, 12)).toBe(5);
  });

  it('collapses to 0 for an empty room', () => {
    expect(clampReplaySeq(7, 0)).toBe(0);
    expect(clampReplaySeq(-1, 0)).toBe(0);
  });
});

describe('scrubLabel — the read-only position label', () => {
  it('names the sequence and the head', () => {
    expect(scrubLabel(3, 12)).toBe('rev 3 of 12 · read-only');
  });

  it('names rev 0 of 0 for an empty room', () => {
    expect(scrubLabel(0, 0)).toBe('rev 0 of 0 · read-only');
  });

  it('clamps an out-of-range sequence to the head', () => {
    expect(scrubLabel(99, 12)).toBe('rev 12 of 12 · read-only');
  });
});

describe('replayStoreSnapshot — the replay rendered as store state', () => {
  it('copies the replay snapshot and carries nothing live', () => {
    const snapshot = fixtureSnapshot();
    const store = replayStoreSnapshot(snapshot);
    expect(store.status).toBe('open');
    expect(store.data.seq).toBe(snapshot.seq);
    expect(store.data.room).toEqual(snapshot.room);
    expect(store.data.sponsors).toEqual(snapshot.sponsors);
    expect(store.data.cards).toEqual(snapshot.cards);
    expect(store.data.revisions).toEqual(snapshot.revisions);
    expect(store.data.proposals).toEqual(snapshot.proposals);
    expect(store.data.comments).toEqual(snapshot.comments);
    expect(store.data.edges).toEqual(snapshot.edges);
    expect(store.data.stale).toEqual(snapshot.stale);
    expect(store.data.decisions).toEqual(snapshot.decisions);
    expect(store.data.loops).toEqual(snapshot.loops);
    expect(store.data.variants).toEqual(snapshot.variants);
    expect(store.data.trials).toEqual(snapshot.trials);
    expect(store.data.state).toEqual(snapshot.state);
    expect(store.data.presence).toEqual([]);
    expect(store.data.checkRuns).toEqual([]);
    expect(store.data.session).toBeNull();
    expect(store.data.agentLabels.size).toBe(0);
    expect(store.data.error).toBeNull();
  });

  it('holds the replay cards and revisions only, copied away from the payload', () => {
    const snapshot = fixtureSnapshot();
    const store = replayStoreSnapshot(snapshot);
    expect(store.data.cards).not.toBe(snapshot.cards);
    expect(store.data.revisions).not.toBe(snapshot.revisions);
    const cardCount = store.data.cards.length;
    snapshot.cards.pop();
    expect(store.data.cards).toHaveLength(cardCount);
  });

  it('renders the cards a replay payload names, not the live room', () => {
    const fixture = fixtureSnapshot();
    const raw = { ...fixture, cards: fixture.cards.slice(0, 1) };
    const parsed = replayParse(raw);
    const store = replayStoreSnapshot(parsed);
    expect(store.data.cards).toHaveLength(1);
    expect(store.data.cards.map((card) => card.id)).toEqual([fixture.cards[0]?.id]);
  });
});

describe('replayParse — the replay payload is schema-checked', () => {
  it('parses a real room snapshot', () => {
    expect(() => replayParse(fixtureSnapshot())).not.toThrow();
  });

  it('refuses a malformed replay payload', () => {
    expect(() => replayParse({ roomId: 'room_kiln01', seq: 3 })).toThrow();
    expect(() => replayParse(null)).toThrow();
  });
});

describe('the replay board compiles the revision that was head then', () => {
  const snapshot = fixtureSnapshot();
  const protoCard = snapshot.cards.find((card) => card.type === 'prototype');
  if (protoCard === undefined) throw new Error('fixture has no prototype card');
  const protoRevisions = snapshot.revisions.filter((revision) => revision.objectId === protoCard.id);
  const latest = [...protoRevisions].sort((a, b) => b.seq - a.seq)[0];
  if (latest === undefined) throw new Error('fixture prototype has no revisions');

  it('names the highest revision in the replay, not the live head', () => {
    expect(replayHeadRevision(snapshot, protoCard.id)?.revisionId).toBe(latest.revisionId);
    const earlier = {
      ...snapshot,
      revisions: protoRevisions.filter((revision) => revision.seq < latest.seq),
    };
    const earlierHead = replayHeadRevision(earlier, protoCard.id);
    expect(earlierHead?.revisionId).not.toBe(latest.revisionId);
    expect(earlierHead?.seq).toBeLessThan(latest.seq);
  });

  it('answers null for a card the replay does not hold yet', () => {
    expect(replayHeadRevision(snapshot, 'obj_not_in_replay')).toBeNull();
  });

  it('leaves a replayed head with an empty scaffold script pending instead of compiling it', () => {
    if (latest.payload.type !== 'prototype') throw new Error('fixture head is not a prototype');
    const scaffold = {
      ...latest,
      payload: SharedRevisionPayload.parse({
        type: 'prototype',
        title: latest.payload.title,
        source: { html: '<main id="app"></main>', css: '', js: '' },
        viewport: latest.payload.viewport,
        checkBar: latest.payload.checkBar,
      }),
    };
    const withScaffold = {
      ...snapshot,
      revisions: [
        ...protoRevisions.filter((revision) => revision.revisionId !== latest.revisionId),
        scaffold,
      ],
    };
    const compileFor = replayCompileFor(withScaffold, (async () => {
      throw new Error('a scaffold revision must never be compiled');
    }) as never);
    expect(compileFor(protoCard)).toBeNull();
  });

  it('hands the canvas a loader for the replayed head revision', async () => {
    const asked: string[] = [];
    const compileRevision = async (revision: { revisionId: string }) => {
      asked.push(revision.revisionId);
      return { outcome: { ok: true as const, module: '', revisionId: revision.revisionId }, runtimeSource: '' };
    };
    const compileFor = replayCompileFor(snapshot, compileRevision as never);
    const load = compileFor(protoCard);
    expect(load).not.toBeNull();
    await load?.();
    expect(asked).toEqual([latest.revisionId]);
    expect(compileFor({ ...protoCard, id: ObjectId.parse('obj_missing01') })).toBeNull();
  });
});

describe('readOnlyActions — scrubbing writes nothing', () => {
  it('refuses state writes and reports it cannot write', async () => {
    const actions = readOnlyActions();
    expect(actions.canWriteState()).toBe(false);
    await expect(actions.writeState('obj_proto01', 'email', 'a@b.c')).rejects.toThrow(
      /read-only replay/i,
    );
    await expect(actions.writeState('obj_proto01', 'email', null)).rejects.toThrow(
      /cannot write room state/i,
    );
  });

  it('leaves room state untouched when every mutating action is called', () => {
    const store = replayStoreSnapshot(fixtureSnapshot());
    const before = JSON.stringify(store.data.state);
    const actions = readOnlyActions();
    actions.pinComment('obj_proto01', 0.5, 0.5, 'a pin');
    actions.moveCard('obj_proto01', 900, 700);
    actions.rippleForward('obj_tasks01');
    actions.rippleBackFromComment('cmt_0001');
    actions.focusCard('obj_proto01');
    expect(JSON.stringify(store.data.state)).toBe(before);
  });
});
