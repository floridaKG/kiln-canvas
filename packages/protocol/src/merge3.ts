import { z } from 'zod';
import { type CardContent } from './cards.js';
import { RevisionId, ObjectId } from './ids.js';
import { boundedString, JsonValue } from './primitives.js';

/**
 * A three-way content merge for a re-base: what the author drafted (`proposal`), what
 * the card looks like now (`head`), and what both were drafted on (`base`).
 *
 * Nodes where only one side moved take that side; nodes where both moved the same way
 * take it too; nodes where both moved differently are conflicts, reported as sections
 * carrying all three sides. There is no line-level text merge and no invented
 * resolution: text is not a structure a server can fuse, so a text field both sides
 * edited is a conflict for a human to resolve.
 */

/** One conflicting section, named by its content path, with all three sides. */
export const RebaseSection = z.strictObject({
  path: boundedString(200),
  base: JsonValue.nullable(),
  proposal: JsonValue.nullable(),
  head: JsonValue.nullable(),
});
export type RebaseSection = z.infer<typeof RebaseSection>;

/** The refusal body a conflicting re-base answers with. Not an `ErrorEnvelope`. */
export const RebaseConflict = z.strictObject({
  type: z.literal('rebase-conflict'),
  status: z.literal(409),
  code: z.literal('rebase-conflict'),
  objectId: ObjectId,
  baseRevisionId: RevisionId,
  headRevisionId: RevisionId,
  message: boundedString(500),
  sections: z.array(RebaseSection).min(1),
});
export type RebaseConflict = z.infer<typeof RebaseConflict>;

export type MergeOutcome = { readonly merged: JsonValue } | { readonly sections: RebaseSection[] };

/** The array key an element is identified by, so a merge can pair rows across sides. */
function arrayKey(value: JsonValue): string | null {
  if (value === null || typeof value !== 'object') return null;
  const id = (value as Record<string, JsonValue>)['id'] ?? (value as Record<string, JsonValue>)['checkId'];
  return typeof id === 'string' ? id : null;
}

function sameValue(left: JsonValue, right: JsonValue): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function mergeNode(
  path: string,
  base: JsonValue,
  proposal: JsonValue,
  head: JsonValue,
  sections: RebaseSection[],
): JsonValue {
  // One side unchanged: the other side's move is the answer, whatever it was.
  if (sameValue(base, proposal)) return head;
  if (sameValue(base, head)) return proposal;
  // Both moved the same way: no conflict to name.
  if (sameValue(proposal, head)) return proposal;

  if (Array.isArray(base) && Array.isArray(proposal) && Array.isArray(head)) {
    return mergeArray(path, base, proposal, head, sections);
  }
  if (
    base !== null &&
    proposal !== null &&
    head !== null &&
    typeof base === 'object' &&
    typeof proposal === 'object' &&
    typeof head === 'object' &&
    !Array.isArray(base) &&
    !Array.isArray(proposal) &&
    !Array.isArray(head)
  ) {
    return mergeObject(
      path,
      base as Record<string, JsonValue>,
      proposal as Record<string, JsonValue>,
      head as Record<string, JsonValue>,
      sections,
    );
  }
  // Both moved, differently, and the node is not a structure to recurse into.
  sections.push({ path, base, proposal, head });
  return proposal;
}

function mergeObject(
  path: string,
  base: Record<string, JsonValue>,
  proposal: Record<string, JsonValue>,
  head: Record<string, JsonValue>,
  sections: RebaseSection[],
): JsonValue {
  const keys = new Set([...Object.keys(base), ...Object.keys(proposal), ...Object.keys(head)]);
  const merged: Record<string, JsonValue> = {};
  for (const key of keys) {
    const childPath = path.length === 0 ? key : `${path}.${key}`;
    const inBase = key in base;
    const inProposal = key in proposal;
    const inHead = key in head;
    // Added by one side, absent in the other two: take the addition.
    if (!inBase && inProposal && !inHead) {
      merged[key] = proposal[key] as JsonValue;
      continue;
    }
    if (!inBase && !inProposal && inHead) {
      merged[key] = head[key] as JsonValue;
      continue;
    }
    if (!inBase || !inProposal || !inHead) {
      // Removed on one side and changed on the other: a human resolves it.
      sections.push({
        path: childPath,
        base: inBase ? (base[key] as JsonValue) : null,
        proposal: inProposal ? (proposal[key] as JsonValue) : null,
        head: inHead ? (head[key] as JsonValue) : null,
      });
      continue;
    }
    merged[key] = mergeNode(childPath, base[key] as JsonValue, proposal[key] as JsonValue, head[key] as JsonValue, sections);
  }
  return merged;
}

function mergeArray(
  path: string,
  base: readonly JsonValue[],
  proposal: readonly JsonValue[],
  head: readonly JsonValue[],
  sections: RebaseSection[],
): JsonValue {
  const keyed = base.every(arrayKey) && proposal.every(arrayKey) && head.every(arrayKey);
  if (!keyed) {
    // Positional lists have no identity to merge by: both-edited is a conflict.
    sections.push({ path, base, proposal, head });
    return proposal;
  }
  const byId = (rows: readonly JsonValue[]) => {
    const map = new Map<string, JsonValue>();
    for (const row of rows) map.set(arrayKey(row) as string, row);
    return map;
  };
  const baseById = byId(base);
  const proposalById = byId(proposal);
  const headById = byId(head);
  const ids = new Set([...baseById.keys(), ...proposalById.keys(), ...headById.keys()]);

  const merged: JsonValue[] = [];
  for (const id of ids) {
    const inBase = baseById.has(id);
    const inProposal = proposalById.has(id);
    const inHead = headById.has(id);
    const childPath = `${path}[${id}]`;
    if (!inBase && inProposal && !inHead) {
      merged.push(proposalById.get(id) as JsonValue);
      continue;
    }
    if (!inBase && !inProposal && inHead) {
      merged.push(headById.get(id) as JsonValue);
      continue;
    }
    if (!inBase || !inProposal || !inHead) {
      sections.push({
        path: childPath,
        base: (baseById.get(id) as JsonValue | undefined) ?? null,
        proposal: (proposalById.get(id) as JsonValue | undefined) ?? null,
        head: (headById.get(id) as JsonValue | undefined) ?? null,
      });
      continue;
    }
    merged.push(
      mergeNode(
        childPath,
        baseById.get(id) as JsonValue,
        proposalById.get(id) as JsonValue,
        headById.get(id) as JsonValue,
        sections,
      ),
    );
  }
  return merged;
}

export type ContentMerge = { readonly merged: JsonValue } | { readonly conflict: RebaseConflict };

/**
 * Merges one card's content three ways. A re-base can only ever answer a proposal
 * whose type still matches the card, so a type change is refused before any merge
 * runs: the server cannot invent a different card shape out of one.
 */
export function mergeCardContent(input: {
  readonly objectId: ObjectId;
  readonly baseRevisionId: RevisionId;
  readonly headRevisionId: RevisionId;
  readonly base: CardContent;
  readonly proposal: CardContent;
  readonly head: CardContent;
}): ContentMerge {
  if (input.base.type !== input.proposal.type || input.proposal.type !== input.head.type) {
    throw new Error(
      `a re-base merges one card type; base ${input.base.type}, proposal ${input.proposal.type}, head ${input.head.type}`,
    );
  }
  // A card's content is JSON by construction; the protocol's branded fields are strings
  // at runtime, so the merge works on the plain JSON view of it.
  const asJson = (content: CardContent): JsonValue => content as unknown as JsonValue;
  const sections: RebaseSection[] = [];
  const merged = mergeNode('', asJson(input.base), asJson(input.proposal), asJson(input.head), sections);
  if (sections.length > 0) {
    return {
      conflict: RebaseConflict.parse({
        type: 'rebase-conflict',
        status: 409,
        code: 'rebase-conflict',
        objectId: input.objectId,
        baseRevisionId: input.baseRevisionId,
        headRevisionId: input.headRevisionId,
        message: `the proposal conflicts with the current head in ${sections.length} section(s)`,
        sections,
      }),
    };
  }
  return { merged };
}
