import {
  EMPTY_ROOM_STATE,
  isNewerSequence,
  type ActorIdentity,
  type AutoresearchLoop,
  type Card,
  type CardDelta,
  type CausalEdge,
  type CheckRun,
  type Decision,
  type ErrorEnvelope,
  type PinComment,
  type PresenceEntry,
  type Proposal,
  type Revision,
  type Room,
  type RoomSeq,
  type RoomState,
  type ScopedToken,
  type Sponsor,
  type StalenessRecord,
  type Trial,
  type Variant,
  type WsServerEvent,
} from '@kiln/protocol';

/** The identity this client authenticated as, plus the token the server issued. */
export interface SessionInfo {
  actor: ActorIdentity;
  sponsor: Sponsor;
  token: ScopedToken;
}

/**
 * Flat, render-ready room state. `RoomSnapshot` is authoritative but nested; the
 * canvas reads these arrays directly and deltas mutate exactly one of them.
 */
export interface RoomData {
  seq: RoomSeq;
  room: Room | null;
  sponsors: Sponsor[];
  cards: Card[];
  revisions: Revision[];
  proposals: Proposal[];
  comments: PinComment[];
  edges: CausalEdge[];
  stale: StalenessRecord[];
  decisions: Decision[];
  presence: PresenceEntry[];
  checkRuns: CheckRun[];
  /** The loop surface, carried whole by the snapshot so a reconnect rebuilds it. */
  loops: AutoresearchLoop[];
  variants: Variant[];
  trials: Trial[];
  /**
   * The live state a prototype's controls write, with the room's own counter. It
   * arrives whole in every snapshot, so a reconnecting tab rebuilds it without a
   * second round trip, and it is keyed `<cardId>/<name>` so one card's keys are
   * never another's.
   */
  state: RoomState;
  session: SessionInfo | null;
  /** Agent session id -> its label, so an agent is always named, never bare. */
  agentLabels: ReadonlyMap<string, string>;
  error: ErrorEnvelope | null;
}

export const EMPTY_ROOM_DATA: RoomData = {
  seq: 0,
  room: null,
  sponsors: [],
  cards: [],
  revisions: [],
  proposals: [],
  comments: [],
  edges: [],
  stale: [],
  decisions: [],
  presence: [],
  checkRuns: [],
  loops: [],
  variants: [],
  trials: [],
  state: EMPTY_ROOM_STATE,
  session: null,
  agentLabels: new Map(),
  error: null,
};

function withPosition(card: Card, x: number, y: number, zIndex: number): Card {
  switch (card.type) {
    case 'brief':
      return { ...card, x, y, zIndex };
    case 'prototype':
      return { ...card, x, y, zIndex };
    case 'tasks':
      return { ...card, x, y, zIndex };
  }
}

function applyCardDelta(cards: Card[], stale: StalenessRecord[], delta: CardDelta): { cards: Card[]; stale: StalenessRecord[] } {
  switch (delta.op) {
    case 'upsert': {
      const without = cards.filter((card) => card.id !== delta.card.id);
      return { cards: [...without, delta.card], stale };
    }
    case 'move':
      return {
        cards: cards.map((card) =>
          card.id === delta.objectId ? withPosition(card, delta.x, delta.y, delta.zIndex) : card,
        ),
        stale,
      };
    case 'remove':
      return { cards: cards.filter((card) => card.id !== delta.objectId), stale };
    case 'stale': {
      const without = stale.filter((record) => record.edgeId !== delta.record.edgeId);
      return { cards, stale: [...without, delta.record] };
    }
  }
}

/**
 * Applies one server event. Every seq-carrying event is dropped unless it is
 * strictly newer than what this client already applied, so replayed and
 * out-of-order deltas are no-ops. A snapshot is a full resync: it is accepted
 * when it is at least as new as the local state, and it replaces everything the
 * server owns.
 */
export function applyServerEvent(data: RoomData, event: WsServerEvent): RoomData {
  switch (event.type) {
    case 'server.session':
      return { ...data, session: { actor: event.actor, sponsor: event.sponsor, token: event.token } };

    case 'server.snapshot': {
      if (event.seq < data.seq) return data;
      const snapshot = event.snapshot;
      return {
        ...data,
        seq: Math.max(data.seq, event.seq),
        room: snapshot.room,
        sponsors: snapshot.sponsors,
        cards: snapshot.cards,
        revisions: snapshot.revisions,
        proposals: snapshot.proposals,
        comments: snapshot.comments,
        edges: snapshot.edges,
        stale: snapshot.stale,
        decisions: snapshot.decisions,
        loops: snapshot.loops,
        variants: snapshot.variants,
        trials: snapshot.trials,
        // The snapshot carries the whole state with its own counter, so replacing it
        // wholesale is correct: a key this tab had that the room no longer holds is
        // gone because the room removed it.
        state: snapshot.state,
        error: null,
      };
    }

    case 'server.cardDelta': {
      if (!isNewerSequence(data.seq, event.seq)) return data;
      const next = applyCardDelta(data.cards, data.stale, event.delta);
      return { ...data, seq: event.seq, cards: next.cards, stale: next.stale };
    }

    case 'server.presence': {
      if (!isNewerSequence(data.seq, event.seq)) return data;
      const key = presenceKey(event.entry);
      const others = data.presence.filter((entry) => presenceKey(entry) !== key);
      return {
        ...data,
        seq: event.seq,
        presence: event.change === 'join' ? [...others, event.entry] : others,
      };
    }

    case 'server.revisionLanded': {
      if (!isNewerSequence(data.seq, event.seq)) return data;
      const others = data.revisions.filter((revision) => revision.revisionId !== event.revision.revisionId);
      return { ...data, seq: event.seq, revisions: [...others, event.revision] };
    }

    case 'server.proposalCreated': {
      if (!isNewerSequence(data.seq, event.seq)) return data;
      const others = data.proposals.filter((proposal) => proposal.id !== event.proposal.id);
      return { ...data, seq: event.seq, proposals: [...others, event.proposal] };
    }

    case 'server.commentPinned': {
      if (!isNewerSequence(data.seq, event.seq)) return data;
      const others = data.comments.filter((comment) => comment.id !== event.comment.id);
      return { ...data, seq: event.seq, comments: [...others, event.comment] };
    }

    case 'server.checkRunRecorded': {
      if (!isNewerSequence(data.seq, event.seq)) return data;
      const others = data.checkRuns.filter((run) => run.id !== event.run.id);
      return { ...data, seq: event.seq, checkRuns: [...others, event.run] };
    }

    case 'server.trialRecorded': {
      if (!isNewerSequence(data.seq, event.seq)) return data;
      const others = data.trials.filter((trial) => trial.id !== event.trial.id);
      return { ...data, seq: event.seq, trials: [...others, event.trial] };
    }

    case 'server.variantCreated': {
      if (!isNewerSequence(data.seq, event.seq)) return data;
      const others = data.variants.filter((variant) => variant.id !== event.variant.id);
      return { ...data, seq: event.seq, variants: [...others, event.variant] };
    }

    case 'server.loopUpdated': {
      if (!isNewerSequence(data.seq, event.seq)) return data;
      // The loop event carries only the scoreboard; the trial's own row (score, delta,
      // outcome) arrives as `server.trialRecorded`, so no number here is invented.
      const loops = data.loops.map((loop) =>
        loop.id === event.loopId
          ? {
              ...loop,
              bestScore: event.bestScore,
              bestVariantId: event.bestVariantId,
              iterationsUsed: event.iterationsUsed,
              status: event.status,
            }
          : loop,
      );
      return { ...data, seq: event.seq, loops };
    }

    case 'server.error':
      return { ...data, error: event.error };
  }
}

export function presenceKey(entry: PresenceEntry): string {
  const actor = entry.actor;
  return actor.kind === 'agent' ? `agent:${actor.agentSessionId}` : `human:${actor.sponsorId}`;
}
