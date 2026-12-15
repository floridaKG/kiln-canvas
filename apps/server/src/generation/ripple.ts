import {
  SharedRevisionPayload,
  type Card,
  type PinComment,
  type Revision,
} from '@kiln/protocol';
import { newItemId } from '../ids.ts';

/**
 * The seam between a ripple and whatever drafts the reconciled content. A forward
 * ripple has to produce a real diff of the *dependent* card that reconciles it with
 * the new upstream revision; a reverse ripple proposes the same for the upstream card
 * a pin comment teaches.
 *
 * Two implementations ship, exactly as for variants: an OpenAI-compatible client (any
 * provider, key handled in `chat.ts`) and the deterministic reconciliation below,
 * which is what runs when no key is configured and what the tests use.
 */
export type RippleDraftRequest = {
  /** The card whose content must change. */
  readonly dependent: Card;
  /** Its current head: the content the draft is a diff of. */
  readonly dependentHead: Revision;
  /** The card that moved (forward) or the card the comment was pinned to (reverse). */
  readonly source: Card;
  /** The upstream revision that carries the new intent. */
  readonly sourceRevision: Revision;
  /**
   * The pin comment a reverse ripple carries, when there is one. It is the rationale
   * source the proposal's origin names, so the draft is derived from it too rather
   * than from the prototype's content alone.
   */
  readonly comment?: PinComment | undefined;
};

export type RippleDrafter = {
  draft(request: RippleDraftRequest): Promise<SharedRevisionPayload>;
};

const BRIEF_BODY_LIMIT = 20_000;
const PROTOTYPE_CSS_LIMIT = 100_000;
const TASK_TITLE_LIMIT = 200;
/** How many upstream lines one deterministic reconciliation folds in. */
const MAX_LINES = 8;

function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

function titleOf(payload: Revision['payload']): string {
  return payload.title;
}

/**
 * The intent the upstream revision carries, as lines a dependent card can act on.
 * Read from the revision's own payload, so the draft is anchored to the exact
 * revision named in the proposal's origin.
 */
function upstreamLines(request: RippleDraftRequest): string[] {
  const payload = request.sourceRevision.payload;
  const lines: string[] = [];
  if (request.comment !== undefined) {
    lines.push(`pin comment ${request.comment.id}: ${request.comment.body}`);
  }
  switch (payload.type) {
    case 'brief':
      for (const item of payload.goals) lines.push(`goal: ${item.label}`);
      for (const item of payload.constraints) lines.push(`constraint: ${item.label}`);
      for (const item of payload.openQuestions) lines.push(`open question: ${item.label}`);
      break;
    case 'tasks':
      for (const row of payload.rows) lines.push(`task: ${row.title} (${row.status})`);
      break;
    case 'prototype':
      lines.push(`prototype: ${payload.title} (${payload.viewport})`);
      break;
  }
  if (lines.length > 0) return lines;
  return [`${request.source.type}: ${payload.title}`];
}

/**
 * The offline reconciliation: a genuine edit of the dependent card, derived only from
 * the two revisions, so a room with no provider still ripples and a test can assert
 * the draft differs from both sides. It never copies the source: a brief gains the
 * upstream intent as a note, a tasks card gains the upstream items it is missing (or a
 * reconcile row), and a prototype gains the intent as a CSS comment it can keep.
 */
export function deterministicRipplePayload(
  request: RippleDraftRequest,
): SharedRevisionPayload {
  const head = request.dependentHead.payload;
  if (head.type !== request.dependent.type) {
    throw new Error(
      `head revision ${request.dependentHead.revisionId} does not match card type ${request.dependent.type}`,
    );
  }
  const lines = upstreamLines(request).slice(0, MAX_LINES);
  const header = `Ripple from ${request.source.type} "${titleOf(request.sourceRevision.payload)}" (${request.sourceRevision.revisionId})`;
  switch (head.type) {
    case 'brief': {
      const note = `\n\n### ${header}\n\n${lines.map((line) => `- ${line}`).join('\n')}\n`;
      return SharedRevisionPayload.parse({
        ...head,
        bodyMarkdown: clip(`${head.bodyMarkdown}${note}`, BRIEF_BODY_LIMIT),
      });
    }
    case 'tasks': {
      const known = new Set(head.rows.map((row) => row.title));
      const added = lines
        .filter((line) => !known.has(line))
        .map((line) => ({
          id: newItemId(),
          title: clip(line, TASK_TITLE_LIMIT),
          owner: null,
          status: 'todo' as const,
          acceptanceCriteria: [],
        }));
      // Nothing new to fold in still means the card must move: the row records that
      // the upstream revision was reviewed and needs a decision.
      const rows =
        added.length > 0
          ? [...head.rows, ...added]
          : [
              ...head.rows,
              {
                id: newItemId(),
                title: clip(`Reconcile: ${header}`, TASK_TITLE_LIMIT),
                owner: null,
                status: 'todo' as const,
                acceptanceCriteria: [],
              },
            ];
      return SharedRevisionPayload.parse({ ...head, rows });
    }
    case 'prototype': {
      const comment = `\n/* ${header}\n   ${lines.join('\n   ')} */\n`;
      return SharedRevisionPayload.parse({
        ...head,
        source: { ...head.source, css: clip(`${head.source.css}${comment}`, PROTOTYPE_CSS_LIMIT) },
      });
    }
  }
}

/** The drafter used when no provider is configured, and by every test. */
export class DeterministicRippleDrafter implements RippleDrafter {
  async draft(request: RippleDraftRequest): Promise<SharedRevisionPayload> {
    return deterministicRipplePayload(request);
  }
}
