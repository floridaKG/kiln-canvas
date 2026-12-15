import type {
  Sponsor,
  Card,
  CheckResult,
  CheckRun,
  PinComment,
  RoomState,
} from '@kiln/protocol';
import type { Node } from '@xyflow/react';
import { EMPTY_ROOM_STATE } from '@kiln/protocol';
import type { CompileCacheEntry } from './compileCache';

export type CardNodeData = {
  card: Card;
  stale: boolean;
  /** Why the card is stale, in the causal terms the server recorded. */
  staleReason: string | null;
  /** The forward ripple this card offers, while it is stale. */
  rippleBusy: boolean;
  rippleError: string | null;
  /** False for an observer: the server refuses their write, so no control is shown. */
  canRipple: boolean;
  /** The pin comment whose reverse ripple is in flight on this card. */
  reverseBusyCommentId: string | null;
  /** The failure of a reverse ripple on this card, already scoped to it. */
  reverseError: string | null;
  /** Titles of the upstream cards a pin on this card will be proposed to. */
  reverseTargets: readonly string[];
  /** Revision id -> the label a human reads (`rev 2`), so a pin names its base. */
  revisionLabels: ReadonlyMap<string, string>;
  comments: PinComment[];
  /** Resolved attribution per author, so a pin names who wrote it. */
  agentLabels: ReadonlyMap<string, string>;
  sponsors: readonly Sponsor[];
  checkResults: CheckResult[];
  checkStatus: CheckRun['status'] | null;
  /**
   * The room's live state, carried per node so a prototype's frame can read its own
   * slice without a second subscription. Every card gets the same object; the frame
   * only ever sees the keys prefixed with its own id.
   */
  roomState: RoomState;
  /**
   * Compiles this card's current revision for the sandbox frame, or null when the
   * canvas has no compile route (a read-only tab still reads the module, so this is
   * about the room, not the role). A prototype node hands it to the frame when the
   * frame asks what to render.
   */
  compile: (() => Promise<CompileCacheEntry>) | null;
};

/** What the canvas knows about one card's causal state beyond the card row. */
export interface CausalState {
  /** Reason per stale card id; a card absent here is current. */
  readonly staleReasons: ReadonlyMap<string, string>;
  readonly rippleBusyCardId: string | null;
  readonly rippleError: string | null;
  readonly canRipple: boolean;
  /** The pin comment whose reverse ripple is in flight, if any. */
  readonly reverseBusyCommentId: string | null;
  /** The failure of one reverse ripple, named by the comment it was for. */
  readonly reverseError: { readonly commentId: string; readonly message: string } | null;
  /** Upstream card titles a pin on this card will be proposed to. */
  readonly reverseTargets: ReadonlyMap<string, readonly string[]>;
  /** Revision id -> `rev N`, so a pin can name the base it was anchored to. */
  readonly revisionLabels: ReadonlyMap<string, string>;
}

const NO_CAUSAL_STATE: CausalState = {
  staleReasons: new Map(),
  rippleBusyCardId: null,
  rippleError: null,
  canRipple: false,
  reverseBusyCommentId: null,
  reverseError: null,
  reverseTargets: new Map(),
  revisionLabels: new Map(),
};

export type CardNode = Node<CardNodeData, 'brief' | 'prototype' | 'tasks'>;

/** Latest run per object, keyed by card id. */
function latestRuns(checkRuns: readonly CheckRun[]): Map<string, CheckRun> {
  const latest = new Map<string, CheckRun>();
  for (const run of checkRuns) {
    const current = latest.get(run.objectId);
    if (current === undefined || Date.parse(run.startedAt) >= Date.parse(current.startedAt)) {
      latest.set(run.objectId, run);
    }
  }
  return latest;
}

/**
 * React Flow needs nodes with a stable id and measured geometry; the card's own
 * width/height come from the protocol, so the projection is a straight map and the
 * node component only renders content.
 */
export function toNodes(
  cards: readonly Card[],
  comments: readonly PinComment[],
  staleIds: ReadonlySet<string>,
  checkRuns: readonly CheckRun[],
  sponsors: readonly Sponsor[] = [],
  agentLabels: ReadonlyMap<string, string> = new Map(),
  causal: CausalState = NO_CAUSAL_STATE,
  roomState: RoomState = EMPTY_ROOM_STATE,
  compileFor: ((card: Card) => (() => Promise<CompileCacheEntry>) | null) | null = null,
): CardNode[] {
  const runs = latestRuns(checkRuns);
  return cards.map((card) => {
    const run = runs.get(card.id);
    const stale = staleIds.has(card.id);
    return {
      id: card.id,
      type: card.type,
      position: { x: card.x, y: card.y },
      data: {
        card,
        stale,
        staleReason: causal.staleReasons.get(card.id) ?? null,
        rippleBusy: causal.rippleBusyCardId === card.id,
        // The error belongs to the card whose ripple failed, so a failure on one
        // card is never reported on another.
        rippleError: causal.rippleBusyCardId === card.id ? null : causal.rippleError,
        canRipple: stale && causal.canRipple,
        reverseBusyCommentId: causal.reverseBusyCommentId,
        reverseError:
          causal.reverseError !== null && comments.some(
            (comment) =>
              comment.id === causal.reverseError?.commentId && comment.anchor.objectId === card.id,
          )
            ? causal.reverseError.message
            : null,
        reverseTargets: causal.reverseTargets.get(card.id) ?? [],
        revisionLabels: causal.revisionLabels,
        comments: comments.filter((comment) => comment.anchor.objectId === card.id),
        checkResults: run?.results ?? [],
        checkStatus: run?.status ?? null,
        sponsors,
        agentLabels,
        roomState,
        // Only a prototype has anything to compile; every other card gets null so a
        // node never has to ask what kind of card it is holding.
        compile: card.type === 'prototype' && compileFor !== null ? compileFor(card) : null,
      },
      style: { width: card.width, height: card.height, zIndex: card.zIndex },
      draggable: true,
      selectable: true,
    };
  });
}


export function staleCardIds(stale: ReadonlyArray<{ objectId: string }>): Set<string> {
  return new Set(stale.map((record) => record.objectId));
}


export type SemanticZoomTier = 'far' | 'mid' | 'near';

/** At a glance the canvas shows titles only; detail appears as the user zooms in. */
export function semanticZoomTier(zoom: number): SemanticZoomTier {
  if (zoom < 0.55) return 'far';
  if (zoom < 0.95) return 'mid';
  return 'near';
}

export function presenceLabel(count: number): string {
  if (count === 0) return 'no one else here';
  if (count === 1) return '1 collaborator';
  return `${count} collaborators`;
}
