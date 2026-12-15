import type {
  Sponsor,
  Card,
  CheckResult,
  CheckRun,
  PinComment,
} from '@kiln/protocol';
import type { Node } from '@xyflow/react';

export type CardNodeData = {
  card: Card;
  stale: boolean;
  comments: PinComment[];
  /** Resolved attribution per author, so a pin names who wrote it. */
  agentLabels: ReadonlyMap<string, string>;
  sponsors: readonly Sponsor[];
  checkResults: CheckResult[];
  checkStatus: CheckRun['status'] | null;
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
): CardNode[] {
  const runs = latestRuns(checkRuns);
  return cards.map((card) => {
    const run = runs.get(card.id);
    return {
      id: card.id,
      type: card.type,
      position: { x: card.x, y: card.y },
      data: {
        card,
        stale: staleIds.has(card.id),
        comments: comments.filter((comment) => comment.anchor.objectId === card.id),
        checkResults: run?.results ?? [],
        checkStatus: run?.status ?? null,
        sponsors,
        agentLabels,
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
