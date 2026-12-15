/**
 * THE PROTOCOL SEAM.
 *
 * Canonical tool names and their typed input schemas live here and nowhere
 * else. One registry, one name surface — no aliases, no second truth path.
 *
 * Until `@kiln/protocol` (L03, lane/room) publishes its SHA, these schemas are
 * declared locally with the same names the protocol announced:
 *
 *   read_room, read_object, read_selection, place_card_beside,
 *   propose_revision, request_review, read_outcome, kiln_pull_accepted
 *
 * When the SHA lands this module is replaced by:
 *
 *   export { ... } from "@kiln/protocol";
 *
 * and every consumer (registry, handlers, tests) keeps compiling against the
 * same symbols. Nothing outside this file may define a tool input shape.
 */

import { z } from "zod";

export const TOOL_NAMES = [
  "read_room",
  "read_object",
  "read_selection",
  "place_card_beside",
  "propose_revision",
  "request_review",
  "read_outcome",
  "kiln_pull_accepted",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

/** Card kinds are fixed by the product: three card types, no free-form kinds. */
export const CARD_KINDS = ["brief", "prototype", "tasks"] as const;
export type CardKind = (typeof CARD_KINDS)[number];

/**
 * Every schema is a strict object: unknown fields are rejected, so no caller
 * can smuggle `sponsorId` or `roomId` into a call. Identity comes only from the
 * verified token.
 */
export const readRoomInput = z.strictObject({
  includeCards: z
    .boolean()
    .optional()
    .describe("When false, return room metadata only. Defaults to true."),
});

export const readObjectInput = z.strictObject({
  objectId: z.string().min(1).max(200).describe("Card id inside the token's room."),
});

export const readSelectionInput = z.strictObject({});

export const placeCardBesideInput = z.strictObject({
  besideObjectId: z
    .string()
    .min(1)
    .max(200)
    .describe("Existing card in the token's room the new card is placed next to."),
  side: z.enum(["left", "right"]).optional().describe("Spatial side. Defaults to right."),
  kind: z.enum(CARD_KINDS).describe("Card type: brief, prototype or tasks."),
  title: z.string().min(1).max(200).describe("Card title shown on the canvas."),
  content: z.string().max(200_000).describe("Initial card body (markdown or sandboxed HTML)."),
});

export const proposeRevisionInput = z.strictObject({
  objectId: z.string().min(1).max(200).describe("Card the revision targets."),
  baseRevisionId: z
    .string()
    .min(1)
    .max(200)
    .describe("Accepted revision this proposal is based on. A stale base is refused."),
  content: z.string().max(200_000).describe("Proposed card body."),
  summary: z.string().min(1).max(500).describe("One-line description of the change."),
});

export const requestReviewInput = z.strictObject({
  objectId: z.string().min(1).max(200).describe("Card under review."),
  revisionId: z.string().min(1).max(200).describe("Exact revision pinned for review."),
  note: z.string().max(2000).optional().describe("Why this needs a human look."),
});

export const readOutcomeInput = z.strictObject({
  outcomeId: z.string().min(1).max(200).describe("Outcome id returned by a prior call."),
});

export const pullAcceptedInput = z.strictObject({
  objectIds: z
    .array(z.string().min(1).max(200))
    .max(200)
    .optional()
    .describe("Subset of cards to export. Defaults to the whole room."),
});

export const toolInputSchemas = {
  read_room: readRoomInput,
  read_object: readObjectInput,
  read_selection: readSelectionInput,
  place_card_beside: placeCardBesideInput,
  propose_revision: proposeRevisionInput,
  request_review: requestReviewInput,
  read_outcome: readOutcomeInput,
  kiln_pull_accepted: pullAcceptedInput,
} as const;

export type ReadRoomInput = z.output<typeof readRoomInput>;
export type ReadObjectInput = z.output<typeof readObjectInput>;
export type ReadSelectionInput = z.output<typeof readSelectionInput>;
export type PlaceCardBesideInput = z.output<typeof placeCardBesideInput>;
export type ProposeRevisionInput = z.output<typeof proposeRevisionInput>;
export type RequestReviewInput = z.output<typeof requestReviewInput>;
export type ReadOutcomeInput = z.output<typeof readOutcomeInput>;
export type PullAcceptedInput = z.output<typeof pullAcceptedInput>;
