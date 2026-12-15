import {
  PrototypeSource,
  boundedString,
  type CheckSuite,
  type MergePart,
  type PrototypeCard,
  type RevisionId,
} from '@kiln/protocol';
import { z } from 'zod';

/**
 * The seam between the loop surface and whatever proposes variants. Two
 * implementations ship: an OpenAI-compatible client (any provider: Fireworks,
 * OpenAI, a local server) and a deterministic offline sweep (what runs when no key
 * is configured, and what the tests use). Everything above the seam is
 * generator-agnostic, and the generator itself is injected at server construction.
 */

/** The revision a candidate is generated from: which one, and the source it holds. */
export type GenerationBase = {
  readonly revisionId: RevisionId;
  readonly source: PrototypeSource;
};

/** How a human framed the race: a short label plus the reasoning behind it. */
export type DirectionBrief = {
  readonly label: string;
  readonly rationale?: string | undefined;
};

/** One Try step the generator is asked for. */
export type VariantRequest = {
  readonly card: PrototypeCard;
  readonly baseRevision: GenerationBase;
  readonly suite: CheckSuite;
  readonly count: number;
  readonly direction?: DirectionBrief;
};

/** One candidate the generator produced: a direction and the full source it renders. */
export type ProposedVariant = {
  readonly direction: { readonly label: string; readonly rationale: string };
  readonly source: PrototypeSource;
};

/** One Synthesize step: fuse the selected parts of two revisions into one candidate. */
export type ComposeRequest = {
  readonly card: PrototypeCard;
  readonly sourceRevision: GenerationBase;
  readonly targetRevision: GenerationBase;
  readonly parts: readonly MergePart[];
  readonly suite: CheckSuite;
};

export type VariantGenerator = {
  generate(request: VariantRequest): Promise<readonly ProposedVariant[]>;
  compose(request: ComposeRequest): Promise<ProposedVariant>;
};

export type GenerationFailure =
  /** The source branch does not contain a part that was selected. */
  | 'missing-parts'
  /** The upstream provider could not be reached or refused the request. */
  | 'upstream'
  /** The provider answered, but not with the shape this seam requires. */
  | 'malformed-reply';

/**
 * A generation failure that is safe to show: it names the reason and never the
 * request headers, the API key or the prompt.
 */
export class VariantGenerationError extends Error {
  readonly failure: GenerationFailure;

  constructor(failure: GenerationFailure, reason: string) {
    super(reason);
    this.name = 'VariantGenerationError';
    this.failure = failure;
  }
}

/** The shape a generator reply must have before anything is measured. */
export const ProposedVariantReply = z.strictObject({
  direction: z.strictObject({
    label: boundedString(80),
    rationale: boundedString(300),
  }),
  source: PrototypeSource,
});
export type ProposedVariantReply = z.infer<typeof ProposedVariantReply>;

export const VariantBatchReply = z.strictObject({
  variants: z.array(ProposedVariantReply).min(1),
});
export type VariantBatchReply = z.infer<typeof VariantBatchReply>;

/**
 * Issue paths and codes only: a zod message can quote the value it rejected, and a
 * rejected value may be model output derived from a prompt, so it is not echoed.
 */
export function replyIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.length === 0 ? '(reply)' : issue.path.join('.')}: ${issue.code}`)
    .join('; ');
}
