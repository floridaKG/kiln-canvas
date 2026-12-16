import type {
  Card,
  CheckRun,
  CherryPickRequest,
  MergePart,
  PrototypeContent,
  Revision,
  RevisionId,
  Trial,
  Variant,
} from '@kiln/protocol';
import { RoomApi, prototypeAt } from './roomApi';
import type { RaceSurface } from '../canvas/raceAdapter';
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
  /** The one module that owns how racing is spelled on the wire. */
  surface: RaceSurface;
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
  const { api, surface, card } = options;
  const base = await api.headRevision(card.id);
  if (base === null) throw new Error('this card has no revision to fork yet');
  const content = prototypeAt(card, base);
  if (content === null) throw new Error('only a prototype card can be forked into variants');

  // The fork's source carries the width placeholder, so each racing parameter set
  // renders a genuinely different document. The original card keeps real CSS.
  const parameterized = parameterizeWidth(content);

  const { card: forkCard, revision: forkRevision } = await surface.forkCard(card, parameterized);
  const { loop } = await surface.createLoop(forkCard.id);
  const count = options.branchCount ?? 2;
  const branches: ForkResult['branches'] = [];
  for (let index = 0; index < count; index += 1) {
    const name = `variant-${index + 1}`;
    const branch = await surface.createBranch(forkCard.id, name, forkRevision.revisionId);
    branches.push({ branchId: branch.id, name, label: name });
  }

  const trials: RaceTrial[] = [];
  for (const [index, candidate] of VARIANT_PARAMS.entries()) {
    const branch = branches[index % branches.length];
    if (branch === undefined) break;
    const recorded = await surface.race({
      loopId: loop.id,
      branchId: branch.branchId,
      revisionId: forkRevision.revisionId,
      label: candidate.label,
      params: candidate.params,
    });
    trials.push({ trial: recorded.trial, variant: recorded.variant, run: recorded.run });
  }

  return { loopId: loop.id, branches, trials, forkCardId: forkCard.id, forkCard, forkRevision, baseRevision: base };
}

export interface SynthesizeInput {
  api: RoomApi;
  surface: RaceSurface;
  forkCard: Card;
  winner: { trial: Trial; variant: Variant };
  targetCard: Card;
  targetRevision: Revision;
}

/**
 * A whole-prototype cherry-pick part: the selector of the root element in the
 * winning source, so the authority's fusion replaces the target's root with it.
 */
export function wholePrototypePart(html: string): MergePart | null {
  const stripped = html.replace(/<!--[\s\S]*?-->/g, '').trim();
  const match = /<([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\/?>/.exec(stripped);
  if (match === null) return null;
  const tag = match[1]?.toLowerCase();
  if (tag === undefined || tag.length === 0) return null;
  const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(match[2] ?? '')?.[1];
  return {
    selector: id !== undefined && id.length > 0 ? `#${id}` : tag,
    granularity: 'section',
    label: 'whole prototype',
  };
}

export interface SynthesizeOutcome {
  readonly mergeId: string;
  readonly merge: CherryPickRequest;
  readonly candidateRevisionId: RevisionId | null;
  readonly revision: Revision;
  readonly run: CheckRun;
  /** The server's candidate payload, or null when its checks ran red. */
  readonly candidate: PrototypeContent | null;
}

/**
 * Asks the authority to compose and measure the cherry-pick candidate from the
 * winning trial's stored revision. The client never builds the candidate and the
 * human accept step stays in the UI.
 */
export async function synthesize(input: SynthesizeInput): Promise<SynthesizeOutcome> {
  const produced = input.winner.trial.outcome;
  if (produced.outcome !== 'keep') {
    throw new Error('the winning trial produced no revision, so there is nothing to cherry-pick');
  }
  const snapshot = await input.api.snapshot();
  const revision = snapshot.revisions.find((entry) => entry.revisionId === produced.producedRevisionId);
  if (revision === undefined || revision.payload.type !== 'prototype') {
    throw new Error('the winning revision is not a prototype revision');
  }
  const part = wholePrototypePart(revision.payload.source.html);
  if (part === null) {
    throw new Error('the winning revision has no markup to cherry-pick');
  }
  // Synthesis measures against the target card's loop suite. A race runs its loop
  // on the forked sibling, so the target gets its own loop when it has none yet.
  const existingLoop = snapshot.loops
    .filter((loop) => loop.objectId === input.targetCard.id)
    .at(-1);
  const loopId =
    existingLoop === undefined
      ? String((await input.api.createLoop(input.targetCard.id)).loop.id)
      : String(existingLoop.id);
  const merge = await input.surface.createMerge({
    sourceBranchId: input.winner.variant.branchId,
    sourceObjectId: input.forkCard.id,
    sourceRevisionId: revision.revisionId,
    targetObjectId: input.targetCard.id,
    targetRevisionId: input.targetRevision.revisionId,
    parts: [part],
  });
  const synthesized = await input.surface.synthesize({ merge, loopId });
  let candidate: PrototypeContent | null = null;
  if (synthesized.candidateRevisionId !== null) {
    if (synthesized.revision.payload.type !== 'prototype') {
      throw new Error('the synthesized candidate is not a prototype revision');
    }
    candidate = synthesized.revision.payload;
  }
  return {
    mergeId: String(synthesized.merge.id),
    merge: synthesized.merge,
    candidateRevisionId: synthesized.candidateRevisionId,
    revision: synthesized.revision,
    run: synthesized.run,
    candidate,
  };
}
