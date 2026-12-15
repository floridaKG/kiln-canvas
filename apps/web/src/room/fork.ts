import type { Card, PrototypeContent, Revision, Trial, Variant } from '@kiln/protocol';
import { RoomApi, prototypeAt } from './roomApi';
import { type RaceTrial } from '../canvas/race';

/**
 * Candidate parameter sets. Each one is substituted into `{{cardWidth}}` in the
 * prototype source by the server's loop runner, so the check suite measures a
 * genuinely different document per trial instead of a relabelled copy.
 */
export const VARIANT_PARAMS: readonly { label: string; params: Record<string, string | number | boolean> }[] = [
  { label: 'narrow 360', params: { cardWidth: 360 } },
  { label: 'default 560', params: { cardWidth: 560 } },
  { label: 'wide 720', params: { cardWidth: 720 } },
  { label: 'full 1100', params: { cardWidth: 1100 } },
];

/**
 * Rewrites the fork's fixed card width into a `{{cardWidth}}` placeholder. Without
 * this every variant would render byte-identical CSS and the loop would be scoring
 * the same document four times.
 */
export function parameterizeWidth(content: PrototypeContent): PrototypeContent {
  // `{{cardWidth}}` itself contains braces, so the body pattern has to allow them.
  const parameterized = content.source.css.replace(
    /\.card\s*\{((?:[^{}]|\{\{[^}]*\}\})*)\}/,
    (rule: string, body: string) => {
      if (body.includes('{{cardWidth}}')) return rule;
      // Anchor to a declaration boundary so `max-width` is never rewritten.
      const replaced = body.replace(/(^|;)(\s*)width:\s*[^;]+/, '$1$2width: {{cardWidth}}px');
      if (replaced === body) return rule;
      // A leftover cap would render narrower than the width being measured, so the
      // declared width and the rendered width must agree for a trial to be honest.
      return `.card {${replaced.replace(/;\s*max-width:\s*[^;]+/, '')}}`;
    },
  );
  return { ...content, source: { ...content.source, css: parameterized } };
}

export interface ForkResult {
  loopId: string;
  branches: { branchId: string; name: string; label: string }[];
  trials: RaceTrial[];
  forkCardId: string;
  forkCard: Card;
  forkRevision: Revision;
  baseRevision: Revision;
}

export interface ForkOptions {
  api: RoomApi;
  card: Card;
  /** Existing branch ids to race; a fork creates two when this is empty. */
  existingBranchIds?: readonly string[];
  branchCount?: number;
}

/**
 * Try -> Measure -> Keep/Discard, driven from the canvas: fork the prototype into
 * sibling branches, run the loop's pinned suite over each parameter set, and keep
 * whatever the server actually landed.
 */
export async function forkAndRace(options: ForkOptions): Promise<ForkResult> {
  const { api, card } = options;
  const base = await api.headRevision(card.id);
  if (base === null) throw new Error('this card has no revision to fork yet');
  const content = prototypeAt(card, base);
  if (content === null) throw new Error('only a prototype card can be forked into variants');

  // The fork's source carries the width placeholder, so each racing parameter set
  // renders a genuinely different document. The original card keeps real CSS.
  const parameterized = parameterizeWidth(content);

  const forkCard = await api.createCard({
    content: parameterized,
    x: card.x,
    y: card.y + card.height + 60,
    width: card.width,
    height: card.height,
    zIndex: card.zIndex,
  });
  const forkHead = await requireHead(api, forkCard.id);
  const forkRevision = await api.landRevision(forkCard.id, parameterized, forkHead.revisionId);

  const { loop } = await api.createLoop(forkCard.id);
  const count = options.branchCount ?? 2;
  const branches: ForkResult['branches'] = [];
  for (let index = 0; index < count; index += 1) {
    const name = `variant-${index + 1}`;
    const branch = await api.createBranch(forkCard.id, name, forkRevision.revisionId);
    branches.push({ branchId: branch.id, name, label: name });
  }

  const trials: RaceTrial[] = [];
  for (const [index, candidate] of VARIANT_PARAMS.entries()) {
    const branch = branches[index % branches.length];
    if (branch === undefined) break;
    const recorded = await api.recordTrial(
      loop.id,
      branch.branchId,
      forkRevision.revisionId,
      candidate.label,
      candidate.params,
    );
    trials.push({ trial: recorded.trial, variant: recorded.variant, run: recorded.run });
  }

  return { loopId: loop.id, branches, trials, forkCardId: forkCard.id, forkCard, forkRevision, baseRevision: base };
}

async function requireHead(api: RoomApi, objectId: string): Promise<NonNullable<Awaited<ReturnType<RoomApi['headRevision']>>>> {
  const head = await api.headRevision(objectId);
  if (head === null) throw new Error(`card ${objectId} has no revision`);
  return head;
}

export interface SynthesizeInput {
  api: RoomApi;
  forkCard: Card;
  winner: { trial: Trial; variant: Variant };
  targetCard: Card;
  targetRevision: Revision;
  parts: { selector: string; granularity: 'element' | 'section'; label?: string }[];
}

/**
 * Builds the cherry-pick candidate from the winning trial's rendered source and
 * asks the authority for the merge row. The human accept step stays in the UI.
 */
export async function synthesize(input: SynthesizeInput): Promise<{
  mergeId: string;
  candidate: PrototypeContent;
}> {
  const produced = input.winner.trial.outcome;
  if (produced.outcome !== 'keep') {
    throw new Error('the winning trial produced no revision, so there is nothing to cherry-pick');
  }
  const revisions = await input.api.snapshot();
  const revision = revisions.revisions.find((entry) => entry.revisionId === produced.producedRevisionId);
  if (revision === undefined || revision.payload.type !== 'prototype') {
    throw new Error('the winning revision is not a prototype revision');
  }
  const merge = await input.api.createMerge({
    sourceBranchId: input.winner.variant.branchId,
    sourceObjectId: input.forkCard.id,
    sourceRevisionId: revision.revisionId,
    targetObjectId: input.targetCard.id,
    targetRevisionId: input.targetRevision.revisionId,
    parts: input.parts,
  });
  return { mergeId: merge.id, candidate: revision.payload };
}
