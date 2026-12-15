import {
  type ActorIdentity,
  type ChecklistDiff,
  type CompareResult,
  type ObjectId,
  type ProposalComparison,
  type ProposalId,
  type Revision,
  type RevisionDiff,
  type RevisionId,
  type StaleBaseConflict,
} from '@kiln/protocol';
import { actWithRecompare, staleSides, type PromotionGate, type StaleSides } from './promotion';
import type { CardHistory } from '../room/roomApi';

/**
 * One side of a comparison. A proposal side has no `seq`: nothing about it may read
 * as landed, because a proposal has not landed and cannot be presented as accepted.
 */
export interface CompareSide {
  readonly kind: 'revision' | 'proposal';
  readonly objectId: string;
  /** The revision this side shows: the proposal's base revision for a proposal. */
  readonly revisionId: string;
  readonly proposalId: string | null;
  readonly title: string;
  /** Timeline position; null for a proposal, which has none. */
  readonly seq: number | null;
  readonly author: ActorIdentity;
  readonly at: string;
  /** A proposal's lifecycle status, null for a revision. */
  readonly status: string | null;
}

/** One rendered change. Every line came out of the server's typed diff. */
export type CompareLine =
  | { readonly kind: 'text'; readonly label: string; readonly before: string; readonly after: string }
  | { readonly kind: 'added'; readonly label: string }
  | { readonly kind: 'removed'; readonly label: string }
  | { readonly kind: 'changed'; readonly label: string; readonly before: string; readonly after: string };

/**
 * One named region of the card. `changed` is read off the server's entry paths, so
 * an unchanged section collapses without the client comparing any payload itself.
 */
export interface CompareSection {
  readonly id: string;
  readonly label: string;
  readonly changed: boolean;
  readonly lines: readonly CompareLine[];
}

export interface CompareView {
  readonly objectId: string;
  readonly type: RevisionDiff['type'];
  readonly left: CompareSide;
  readonly right: CompareSide;
  /** The proposal being compared, when this is a proposal comparison. */
  readonly proposalId: string | null;
  readonly sections: readonly CompareSection[];
  readonly changedCount: number;
}

function sideOfRevision(revision: Revision): CompareSide {
  return {
    kind: 'revision',
    objectId: revision.objectId,
    revisionId: revision.revisionId,
    proposalId: null,
    title: revision.payload.title,
    seq: revision.seq,
    author: revision.author,
    at: revision.createdAt,
    status: null,
  };
}

function sideOfProposal(comparison: ProposalComparison): CompareSide {
  return {
    kind: 'proposal',
    objectId: comparison.proposal.objectId,
    revisionId: comparison.baseRevision.revisionId,
    proposalId: comparison.proposal.id,
    title: comparison.proposal.payload.title,
    // A proposal has no timeline position: showing one would imply it landed.
    seq: null,
    author: comparison.proposal.author,
    at: comparison.proposal.createdAt,
    status: comparison.proposal.status,
  };
}

/** Whether the server's diff named anything inside `section`. */
function covers(path: string, section: string): boolean {
  return path === section || path.startsWith(`${section}[`) || path.startsWith(`${section}.`);
}

function section(
  diff: RevisionDiff,
  id: string,
  label: string,
  lines: readonly CompareLine[],
): CompareSection {
  return {
    id,
    label,
    changed: diff.entries.some((entry) => covers(entry.path, id)),
    lines,
  };
}

function valueLabel(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function textLine(
  label: string,
  change: { before: string; after: string } | undefined,
): CompareLine[] {
  return change === undefined ? [] : [{ kind: 'text', label, before: change.before, after: change.after }];
}

const CHECKED = '☑';
const UNCHECKED = '☐';

function checklistLines(diff: RevisionDiff, path: string, checklist: ChecklistDiff): CompareLine[] {
  const lines: CompareLine[] = [];
  for (const item of checklist.added) lines.push({ kind: 'added', label: item.label });
  for (const item of checklist.removed) lines.push({ kind: 'removed', label: item.label });
  for (const toggle of checklist.toggled) {
    lines.push({
      kind: 'changed',
      label: toggle.label,
      before: toggle.before ? CHECKED : UNCHECKED,
      after: toggle.after ? CHECKED : UNCHECKED,
    });
  }
  // A relabelled item is a real change the typed lists above do not carry, so it is
  // read from the entry the server emitted rather than re-derived here.
  for (const entry of diff.entries) {
    if (!entry.path.startsWith(`${path}[`) || !entry.path.endsWith('].label')) continue;
    lines.push({
      kind: 'changed',
      label: 'relabelled',
      before: valueLabel(entry.before),
      after: valueLabel(entry.after),
    });
  }
  return lines;
}

function checkBarLines(diff: Extract<RevisionDiff, { type: 'prototype' }>): CompareLine[] {
  const lines: CompareLine[] = [];
  for (const check of diff.checkBar.added) lines.push({ kind: 'added', label: check.label });
  for (const check of diff.checkBar.removed) lines.push({ kind: 'removed', label: check.label });
  for (const change of diff.checkBar.changed) {
    lines.push({
      kind: 'changed',
      label: change.after.label,
      before: change.before.label,
      after: change.after.label,
    });
  }
  if (diff.checkBar.reordered) {
    lines.push({ kind: 'changed', label: 'execution order', before: 'previous', after: 'changed' });
  }
  return lines;
}

function ownerLabel(owner: unknown): string {
  if (owner === null || owner === undefined) return 'unassigned';
  if (typeof owner === 'object' && 'kind' in owner) {
    const actor = owner as { kind: string; sponsorId?: string };
    return `${actor.kind} ${actor.sponsorId ?? ''}`.trim();
  }
  return valueLabel(owner);
}

function rowFieldLabel(field: string, value: unknown): string {
  if (field === 'owner') return ownerLabel(value);
  if (field === 'acceptanceCriteria') {
    return `${Array.isArray(value) ? value.length : 0} criteria`;
  }
  return valueLabel(value);
}

function sectionsOf(diff: RevisionDiff): CompareSection[] {
  const sections: CompareSection[] = [
    section(diff, 'title', 'Title', textLine('title', diff.title)),
  ];

  if (diff.type === 'brief') {
    sections.push(section(diff, 'bodyMarkdown', 'Body', textLine('body', diff.bodyMarkdown)));
    sections.push(section(diff, 'goals', 'Goals', checklistLines(diff, 'goals', diff.goals)));
    sections.push(
      section(diff, 'constraints', 'Constraints', checklistLines(diff, 'constraints', diff.constraints)),
    );
    sections.push(
      section(
        diff,
        'openQuestions',
        'Open questions',
        checklistLines(diff, 'openQuestions', diff.openQuestions),
      ),
    );
    return sections;
  }

  if (diff.type === 'prototype') {
    for (const file of ['html', 'css', 'js'] as const) {
      sections.push(
        section(diff, `source.${file}`, `Source · ${file}`, textLine(file, diff.source[file])),
      );
    }
    sections.push(section(diff, 'viewport', 'Viewport', textLine('viewport', diff.viewport)));
    sections.push(section(diff, 'checkBar', 'Check bar', checkBarLines(diff)));
    return sections;
  }

  const lines: CompareLine[] = [];
  for (const row of diff.rows.added) lines.push({ kind: 'added', label: row.title });
  for (const row of diff.rows.removed) lines.push({ kind: 'removed', label: row.title });
  for (const row of diff.rows.changed) {
    for (const change of row.fields) {
      lines.push({
        kind: 'changed',
        label: `${change.field} · ${row.id}`,
        before: rowFieldLabel(change.field, change.before),
        after: rowFieldLabel(change.field, change.after),
      });
    }
  }
  sections.push(section(diff, 'rows', 'Task rows', lines));
  return sections;
}

/**
 * The compare view model, projected from what the server sent. Nothing here reads a
 * payload field to work out whether it moved: `diff` is the authority, and a
 * comparison that arrives without one has no sections rather than a client diff.
 */
export function compareView(result: CompareResult): CompareView {
  const isProposal = 'proposal' in result;
  const diff: RevisionDiff | undefined = result.diff;
  const left: CompareSide = isProposal
    ? sideOfRevision(result.baseRevision)
    : sideOfRevision(result.left);
  const right: CompareSide = isProposal ? sideOfProposal(result) : sideOfRevision(result.right);
  const sections = diff === undefined ? [] : sectionsOf(diff);
  return {
    objectId: result.objectId,
    // A comparison with no typed diff still names its card type from the payload it
    // carries; the sections stay empty until the server sends entries.
    type: diff?.type ?? (isProposal ? result.proposal.payload.type : result.right.payload.type),
    left,
    right,
    proposalId: isProposal ? result.proposal.id : null,
    sections,
    changedCount: sections.filter((entry) => entry.changed).length,
  };
}

/** One decision the server will accept, built from the comparison on screen. */
export interface DecisionRequest {
  readonly objectId: ObjectId;
  readonly revisionId: RevisionId;
  readonly baseRevisionId: RevisionId;
  readonly kind: 'approve' | 'decline';
  readonly rationale: string;
  readonly proposalId?: ProposalId;
}

/**
 * Names the revision a decision is about. A proposal has not landed, so approving
 * one names the proposal (which the server closes) and the base it was drafted on.
 * A revision comparison approves the right-hand revision. Either way `baseRevisionId`
 * is the revision the human saw as current: the server refuses a moved base with a
 * 409, which is the comparison this view then re-reads instead of retrying.
 */
export function decisionRequestFor(
  result: CompareResult,
  kind: 'approve' | 'decline',
  rationale: string,
): DecisionRequest {
  if ('proposal' in result) {
    return {
      objectId: result.objectId,
      revisionId: result.baseRevision.revisionId,
      baseRevisionId: result.baseRevision.revisionId,
      kind,
      rationale,
      proposalId: result.proposal.id,
    };
  }
  return {
    objectId: result.objectId,
    revisionId: result.right.revisionId,
    baseRevisionId: result.right.revisionId,
    kind,
    rationale,
  };
}

/**
 * What the modal offers where Accept/Decline would be. An agent is told why it may
 * not decide — a reason, not a control that merely looks disabled.
 */
export type DecisionControls =
  | { readonly kind: 'actions' }
  | {
      readonly kind: 'reason';
      readonly reason: 'no-session' | 'human-only' | 'missing-scope';
      readonly message: string;
    };

export function decisionControls(gate: PromotionGate): DecisionControls {
  return gate.enabled
    ? { kind: 'actions' }
    : { kind: 'reason', reason: gate.reason, message: gate.message };
}

export type CompareActOutcome =
  | {
      readonly kind: 'decided';
      /** The comparison the decision was recorded against. */
      readonly result: CompareResult;
      readonly request: DecisionRequest;
    }
  | {
      readonly kind: 'stale';
      /** The comparison refetched after the 409: the sides the human now sees. */
      readonly result: CompareResult;
      readonly conflict: StaleBaseConflict;
      readonly sides: StaleSides;
      readonly request: DecisionRequest;
    };

export interface CompareActInput {
  /** The comparison on screen, whose sides the decision names. */
  readonly result: CompareResult;
  readonly kind: 'approve' | 'decline';
  readonly rationale: string;
  /** The server call; it is never a local write. */
  record(request: DecisionRequest): Promise<void>;
  /** Re-reads the comparison from the authority. */
  reload(): Promise<CompareResult>;
}

/**
 * Records a human decision and, when the room answers 409, shows the sides that
 * moved plus the refetched comparison. It never retries the same base: a retry
 * would hide the change the human needs to see.
 */
export async function decideWithRecompare(input: CompareActInput): Promise<CompareActOutcome> {
  const request = decisionRequestFor(input.result, input.kind, input.rationale);
  const outcome = await actWithRecompare<CompareResult>({
    view: input.result,
    act: () => input.record(request),
    reload: input.reload,
  });
  if (outcome.kind === 'done') return { kind: 'decided', result: outcome.view, request };
  return {
    kind: 'stale',
    result: outcome.view,
    conflict: outcome.conflict,
    sides: staleSides(outcome.conflict),
    request,
  };
}

/** The two revisions a card's own Compare opens: the head against its parent. */
export interface ComparePair {
  readonly left: Revision;
  readonly right: Revision;
}

function bySeq(revisions: readonly Revision[]): Revision[] {
  return [...revisions].sort((a, b) => a.seq - b.seq);
}

/** Why a card cannot compare, or null when it can. */
export function boardCompareBlocker(revisions: readonly Revision[]): string | null {
  if (revisions.length === 0) return 'this card has no revisions yet';
  if (revisions.length === 1) return 'this card has one revision, so there is nothing to compare';
  return null;
}

/** The comparison a card offers from the board: its newest revision against the one before. */
export function boardComparePair(revisions: readonly Revision[]): ComparePair | null {
  const ordered = bySeq(revisions);
  const right = ordered[ordered.length - 1];
  const left = ordered[ordered.length - 2];
  if (right === undefined || left === undefined) return null;
  return { left, right };
}

/** History's "compare with current": the chosen row against the server-named head. */
export function historyComparePair(history: CardHistory, revision: Revision): ComparePair | null {
  if (history.headRevisionId === null) return null;
  if (history.headRevisionId === revision.revisionId) return null;
  const head = history.revisions.find((entry) => entry.revisionId === history.headRevisionId);
  if (head === undefined) return null;
  return { left: revision, right: head };
}

/** A card's revisions, in the order its chain holds them. */
export function revisionsOf(
  revisions: readonly Revision[],
  objectId: string,
): Revision[] {
  return bySeq(revisions.filter((revision) => revision.objectId === objectId));
}
