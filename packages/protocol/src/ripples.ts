import { z } from 'zod';
import { ProposalId } from './ids.js';
import { Proposal } from './proposals.js';

/**
 * What a ripple answers with. A ripple is derived and persisted by the server: the
 * caller names the upstream revision that moved (forward) or the pin comment that
 * carries the insight (reverse) and supplies no content at all.
 *
 * One call can touch several cards, so the answer is the list of proposals that now
 * exist. `createdProposalIds` is the idempotency signal: ids written by *this* call.
 * A repeat over the same upstream revision, or over a comment already promoted,
 * answers with the same proposals and an empty list, having written no second row.
 */
export const RippleResponse = z.strictObject({
  proposals: z.array(Proposal),
  createdProposalIds: z.array(ProposalId),
});
export type RippleResponse = z.infer<typeof RippleResponse>;
