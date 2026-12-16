import type {
  Sponsor,
  Card,
  CausalEdge,
  CheckResult,
  CheckRun,
  EdgeRelation,
  PinComment,
  PrototypeCard,
  Revision,
  RoomState,
  StalenessRecord,
} from '@kiln/protocol';
import type { Edge, Node } from '@xyflow/react';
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
  /**
   * True while this prototype has no head revision in the snapshot yet, even though
   * the canvas has a compile route. The node waits instead of mounting the sandbox:
   * a frame with no compiler falls back to executing the card's TSX as a classic
   * script, which is an error and not a preview.
   */
  revisionPending: boolean;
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

/**
 * A prototype's stage needs a height a human can actually click inside; an agent may
 * place the card as small as 320x240, where the stage was 50px and a real click
 * landed on the canvas pane. The card grows to hold the stage rather than clipping
 * it, because `.card-frame` fills the node box and hides its own overflow.
 */
export const PROTOTYPE_STAGE_MIN_HEIGHT = 240;
/**
 * The desktop preview keeps enough vertical room to show a mockup's first screen
 * rather than clipping just below its heading, even when the card was placed short.
 * Far zoom stays a fixed thumbnail so the overview remains legible.
 */
export const PROTOTYPE_DESKTOP_STAGE_MIN_HEIGHT = 420;
/** Header, state bar, stage padding, footer and check bar around the stage. */
const PROTOTYPE_CHROME_HEIGHT = 190;

/**
 * Whether a revision carries prototype script a compiler can turn into a module.
 * A prototype card is born with a scaffold revision whose script is empty;
 * compiling that revision produces an empty module, which the authority refuses
 * (400). Until a revision with real script arrives the card stays pending.
 */
export function revisionHasCompilableSource(revision: Revision): boolean {
  return revision.payload.type === 'prototype' && revision.payload.source.js.trim().length > 0;
}

/** The height a prototype node needs so its stage and controls are reachable. */
export function prototypeNodeHeight(card: Pick<PrototypeCard, 'height'>): number {
  return Math.max(card.height, PROTOTYPE_DESKTOP_STAGE_MIN_HEIGHT + PROTOTYPE_CHROME_HEIGHT);
}

/** The iframe height for a prototype at this zoom tier. */
export function prototypeStageHeight(
  card: Pick<PrototypeCard, 'height'>,
  tier: SemanticZoomTier,
): number {
  // At far zoom the stage is a fixed thumbnail: the card's own height is not the
  // scale a judge reads there, so it does not grow the stage.
  if (tier === 'far') return PROTOTYPE_STAGE_MIN_HEIGHT;
  return Math.max(card.height - PROTOTYPE_CHROME_HEIGHT, PROTOTYPE_DESKTOP_STAGE_MIN_HEIGHT);
}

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
    const compile = card.type === 'prototype' && compileFor !== null ? compileFor(card) : null;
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
        // node never has to ask what kind of card it is holding. A prototype the
        // canvas can compile but whose head revision has not arrived yet is pending,
        // never a legacy preview.
        compile,
        revisionPending: card.type === 'prototype' && compileFor !== null && compile === null,
      },
      style: {
        width: card.width,
        height: card.type === 'prototype' ? prototypeNodeHeight(card) : card.height,
        zIndex: card.zIndex,
      },
      draggable: true,
      selectable: true,
      // React Flow gives every node a tab stop; without a name a screen reader
      // announces "node, group" and the board is unnavigable by keyboard.
      ariaLabel: `${card.type} card: ${card.title}`,
    };
  });
}


export function staleCardIds(stale: ReadonlyArray<{ objectId: string }>): Set<string> {
  return new Set(stale.map((record) => record.objectId));
}

/** What a typed edge means, in the words the canvas shows beside it. */
export const EDGE_RELATIONS: Readonly<Record<EdgeRelation, { label: string; description: string }>> = {
  drives: { label: 'drives', description: 'this card sets the work downstream of it' },
  revises: { label: 'revises', description: 'this card changes what downstream carries' },
  verifies: { label: 'verifies', description: 'this card checks that downstream is right' },
  merges: { label: 'merges', description: 'this card combines the branches below it' },
};

/** The stroke of one relation, so a drives edge is not read as a verifies edge. */
export const EDGE_STROKE: Readonly<Record<EdgeRelation, string>> = {
  drives: '#2f5d8a',
  revises: '#b4522d',
  verifies: '#1f7a4d',
  merges: '#6b4d8a',
};

export type CausalEdgeFlow = Edge<{ relation: EdgeRelation; label: string }, 'causal'>;

/**
 * The handle ids every card node renders. React Flow places an edge by measuring
 * the source and target handle elements inside each node, so the projection and
 * the node components have to agree on these names or the edge is dropped.
 */
export const CARD_HANDLE_IDS = { source: 'card-out', target: 'card-in' } as const;

/**
 * Projects the room's typed causal edges onto the canvas.
 *
 * The edge is the product's central visual claim: a `drives` edge from a brief to
 * the prototype is what makes the board a causal blueprint rather than a set of
 * sticky notes. It is drawn from the endpoint the room recorded — the whole card,
 * or the revision an edge was pinned to — and it is only drawn when both cards are
 * on the board, because an edge to a card this tab has not received would point at
 * nothing.
 *
 * The arrow runs from `from` to `to`, which is the direction the room evaluates
 * staleness in: when the source moves, the target is what goes stale.
 */
export function toEdges(edges: readonly CausalEdge[], cards: readonly Card[]): CausalEdgeFlow[] {
  const present = new Set(cards.map((card) => String(card.id)));
  const flows: CausalEdgeFlow[] = [];
  for (const edge of edges) {
    const source = String(edge.from.objectId);
    const target = String(edge.to.objectId);
    if (!present.has(source) || !present.has(target)) continue;
    const meaning = EDGE_RELATIONS[edge.relation];
    flows.push({
      id: String(edge.id),
      source,
      target,
      type: 'causal',
      // A card is one node whatever revision an endpoint names, so the edge lands on
      // the card; the revision it was pinned to is the stale base, not a second node.
      sourceHandle: CARD_HANDLE_IDS.source,
      targetHandle: CARD_HANDLE_IDS.target,
      animated: false,
      data: { relation: edge.relation, label: meaning.label },
      style: { stroke: EDGE_STROKE[edge.relation] },
      // React Flow owns the edge group's attributes and already labels it with its
      // source and target cards; the relation is carried in `data` and written on
      // the line by the edge component.
      ariaRole: 'group',
    });
  }
  return flows;
}

/** One sentence naming the edges a card depends on, for its own footer. */
export function edgeSummary(edges: readonly CausalEdge[], cardId: string): string | null {
  const incoming = edges.filter((edge) => String(edge.to.objectId) === cardId);
  if (incoming.length === 0) return null;
  const relations = [...new Set(incoming.map((edge) => EDGE_RELATIONS[edge.relation].label))];
  return `from ${relations.join(' + ')} upstream`;
}

/** The edges whose source revision has moved, so a stale edge can read as stale. */
export function staleEdgeIds(stale: readonly StalenessRecord[]): Set<string> {
  return new Set(stale.map((record) => String(record.edgeId)));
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
