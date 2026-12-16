import { RoomSnapshot, type Card, type Revision } from '@kiln/protocol';
import type { RoomData } from '../room/reducer';
import type { RoomStoreSnapshot } from '../room/roomStore';
import type { CompileCacheEntry } from './compileCache';
import type { RoomActions } from './context';
import { revisionHasCompilableSource } from './projection';

/**
 * The scrubber's range. A room with revisions replays rev 1..head; an empty room
 * has only rev 0, so the range never inverts.
 */
export function replayRange(headSeq: number): { readonly min: number; readonly max: number } {
  const max = Number.isFinite(headSeq) ? Math.max(0, Math.trunc(headSeq)) : 0;
  return { min: max >= 1 ? 1 : 0, max };
}

/** An integer sequence inside `replayRange(headSeq)`. */
export function clampReplaySeq(seq: number, headSeq: number): number {
  const range = replayRange(headSeq);
  const value = Number.isFinite(seq) ? Math.trunc(seq) : range.min;
  return Math.min(range.max, Math.max(range.min, value));
}

/**
 * The replay snapshot as the store's shape, so the canvas renders an earlier
 * revision through the same projection. Nothing live rides along: no session, no
 * presence, no check runs, no agent labels, no error — only what the room held at
 * that sequence.
 */
export function replayStoreSnapshot(snapshot: RoomSnapshot): RoomStoreSnapshot {
  const data: RoomData = {
    seq: snapshot.seq,
    room: snapshot.room,
    sponsors: [...snapshot.sponsors],
    cards: [...snapshot.cards],
    revisions: [...snapshot.revisions],
    proposals: [...snapshot.proposals],
    comments: [...snapshot.comments],
    edges: [...snapshot.edges],
    stale: [...snapshot.stale],
    decisions: [...snapshot.decisions],
    presence: [],
    checkRuns: [],
    loops: [...snapshot.loops],
    variants: [...snapshot.variants],
    trials: [...snapshot.trials],
    state: snapshot.state,
    session: null,
    agentLabels: new Map(),
    error: null,
  };
  return { data, status: 'open' };
}

/** `rev 3 of 12 · read-only`, or `rev 0 of 0 · read-only` for an empty room. */
export function scrubLabel(seq: number, headSeq: number): string {
  const range = replayRange(headSeq);
  return `rev ${clampReplaySeq(seq, headSeq)} of ${range.max} · read-only`;
}

/**
 * The actions the board gets during a replay. Every mutation is inert and a state
 * write rejects, so scrubbing cannot write room state even if a node asks it to.
 */
export function readOnlyActions(): RoomActions {
  return {
    pinComment: () => {},
    moveCard: () => {},
    focusCard: () => {},
    rippleForward: () => {},
    rippleBackFromComment: () => {},
    writeState: async () => {
      throw new Error('this is a read-only replay and cannot write room state');
    },
    canWriteState: () => false,
  };
}

/** The replay payload is parsed by the same schema as every other room snapshot. */
export function replayParse(raw: unknown): RoomSnapshot {
  return RoomSnapshot.parse(raw);
}

/**
 * The revision that was head for one card at the replayed sequence. A replay board
 * must compile this revision, never the live head: the frame would otherwise show
 * today's mockup under an earlier revision's label.
 */
export function replayHeadRevision(snapshot: RoomSnapshot, objectId: string): Revision | null {
  return snapshot.revisions
    .filter((revision) => revision.objectId === objectId)
    .reduce<Revision | null>(
      (head, revision) => (head === null || revision.seq > head.seq ? revision : head),
      null,
    );
}

/**
 * The compile loader a replay board hands the canvas: each card compiles the
 * revision that was head at the replayed sequence, never the live head.
 */
export function replayCompileFor(
  snapshot: RoomSnapshot,
  compileRevision: (revision: Revision) => Promise<CompileCacheEntry>,
): (card: Card) => (() => Promise<CompileCacheEntry>) | null {
  return (card) => {
    const head = replayHeadRevision(snapshot, card.id);
    if (head === null || !revisionHasCompilableSource(head)) return null;
    return () => compileRevision(head);
  };
}
