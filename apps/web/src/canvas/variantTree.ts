import type {
  AutoresearchLoop,
  Revision,
  Trial,
  Variant,
} from '@kiln/protocol';

export type VariantState = 'kept' | 'discarded' | 'pending';

/**
 * One variant of the loop, with only what the tree row shows. Every score and
 * delta comes from the server's `Trial` rows; nothing here measures a document or
 * invents a number.
 */
export interface VariantNodeView {
  variant: Variant;
  /** This variant's trials, oldest first. */
  trials: Trial[];
  /** Best measurement in the loop's own direction, from those trial rows. */
  bestScore: number | null;
  /** The delta carried by the most recent trial, as the server recorded it. */
  latestDelta: number | null;
  state: VariantState;
  /** The revision this variant's kept trial landed, if any. */
  keptRevisionId: string | null;
  /**
   * The card's head has moved past the source this variant was measured on, and
   * not because of this variant's own kept revision. Its score is real but it was
   * measured against content the card no longer holds.
   */
  stale: boolean;
  children: VariantNodeView[];
}

export interface VariantTree {
  loop: AutoresearchLoop;
  roots: VariantNodeView[];
  /** Every node in the loop, parents before their children. */
  nodes: VariantNodeView[];
  /** All trials of the loop in measurement order: the sparkline series. */
  trials: Trial[];
  headRevisionId: string | null;
}

export interface VariantWinner {
  variant: Variant;
  trial: Trial;
}

export interface TreeSource {
  loops: readonly AutoresearchLoop[];
  variants: readonly Variant[];
  trials: readonly Trial[];
  revisions: readonly Revision[];
}

function latestLoop(loops: readonly AutoresearchLoop[], objectId: string): AutoresearchLoop | null {
  let chosen: AutoresearchLoop | null = null;
  for (const loop of loops) {
    if (loop.objectId !== objectId) continue;
    if (chosen === null || Date.parse(loop.createdAt) > Date.parse(chosen.createdAt)) chosen = loop;
  }
  return chosen;
}

export function headRevisionOf(revisions: readonly Revision[], objectId: string): Revision | null {
  return revisions.reduce<Revision | null>(
    (head, revision) =>
      revision.objectId === objectId && (head === null || revision.seq > head.seq) ? revision : head,
    null,
  );
}

function bestScoreOf(trials: readonly Trial[], direction: AutoresearchLoop['direction']): number | null {
  let best: number | null = null;
  for (const trial of trials) {
    if (best === null) {
      best = trial.score;
      continue;
    }
    const improves = direction === 'maximize' ? trial.score > best : trial.score < best;
    if (improves) best = trial.score;
  }
  return best;
}

function stateOf(trials: readonly Trial[]): VariantState {
  if (trials.length === 0) return 'pending';
  return trials.some((trial) => trial.outcome.outcome === 'keep') ? 'kept' : 'discarded';
}

function keptRevisionOf(trials: readonly Trial[]): string | null {
  for (const trial of trials) {
    if (trial.outcome.outcome === 'keep') return trial.outcome.producedRevisionId;
  }
  return null;
}

/**
 * Rebuilds one card's variant tree from the snapshot, so a refresh or a reconnect
 * needs no replay. `RoomSnapshot` carries the loop, its variants and every trial;
 * this is a projection over those rows, not a second source of truth.
 */
export function buildVariantTree(source: TreeSource, objectId: string): VariantTree | null {
  const loop = latestLoop(source.loops, objectId);
  if (loop === null) return null;

  const variants = source.variants.filter((variant) => variant.loopId === loop.id);
  const loopTrials = source.trials
    .filter((trial) => trial.loopId === loop.id)
    .sort((a, b) => Date.parse(a.measuredAt) - Date.parse(b.measuredAt));
  const head = headRevisionOf(source.revisions, objectId);
  const headRevisionId = head?.revisionId ?? null;

  const byVariant = new Map<string, Trial[]>();
  for (const trial of loopTrials) {
    const existing = byVariant.get(trial.variantId) ?? [];
    existing.push(trial);
    byVariant.set(trial.variantId, existing);
  }

  const nodesById = new Map<string, VariantNodeView>();
  for (const variant of [...variants].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))) {
    const trials = byVariant.get(variant.id) ?? [];
    const keptRevisionId = keptRevisionOf(trials);
    const stale =
      headRevisionId !== null &&
      headRevisionId !== variant.revisionId &&
      headRevisionId !== keptRevisionId;
    nodesById.set(variant.id, {
      variant,
      trials,
      bestScore: bestScoreOf(trials, loop.direction),
      latestDelta: trials.length === 0 ? null : (trials[trials.length - 1]?.scoreDelta ?? null),
      state: stateOf(trials),
      keptRevisionId,
      stale,
      children: [],
    });
  }

  const roots: VariantNodeView[] = [];
  for (const node of nodesById.values()) {
    const parentId = node.variant.parentVariantId;
    const parent = parentId === null ? undefined : nodesById.get(parentId);
    if (parent === undefined) {
      roots.push(node);
    } else {
      parent.children.push(node);
    }
  }

  const nodes: VariantNodeView[] = [];
  const visit = (node: VariantNodeView): void => {
    nodes.push(node);
    for (const child of node.children) visit(child);
  };
  for (const root of roots) visit(root);

  return { loop, roots, nodes, trials: loopTrials, headRevisionId };
}

/** Depth of a node in its tree, for indentation. Roots are depth 0. */
export function depthOf(tree: VariantTree, node: VariantNodeView): number {
  const byId = new Map(tree.nodes.map((entry) => [entry.variant.id, entry]));
  let depth = 0;
  let current: VariantNodeView | undefined = node;
  const seen = new Set<string>();
  while (current !== undefined) {
    const parentId = current.variant.parentVariantId;
    if (parentId === null || seen.has(parentId)) break;
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (parent === undefined) break;
    depth += 1;
    current = parent;
  }
  return depth;
}

/**
 * The candidate a cherry-pick would take: the best kept trial of the loop, tie
 * broken by the later measurement. A discarded trial is never a winner.
 */
export function treeWinner(tree: VariantTree | null): VariantWinner | null {
  if (tree === null) return null;
  let winner: VariantWinner | null = null;
  for (const node of tree.nodes) {
    for (const trial of node.trials) {
      if (trial.outcome.outcome !== 'keep') continue;
      if (winner === null) {
        winner = { variant: node.variant, trial };
        continue;
      }
      const better =
        tree.loop.direction === 'maximize'
          ? trial.score > winner.trial.score
          : trial.score < winner.trial.score;
      const tied =
        trial.score === winner.trial.score &&
        Date.parse(trial.measuredAt) > Date.parse(winner.trial.measuredAt);
      if (better || tied) winner = { variant: node.variant, trial };
    }
  }
  return winner;
}

/** `+12pt`, `−4pt`, or `±0pt`; a delta is always in score points, never percent. */
export function formatDelta(delta: number | null): string {
  if (delta === null) return '—';
  const points = Math.round(delta * 100);
  if (points === 0) return '±0pt';
  return `${points > 0 ? '+' : '−'}${Math.abs(points)}pt`;
}
