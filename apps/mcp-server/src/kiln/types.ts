/**
 * Room-side domain views the MCP server hands back to an agent.
 *
 * These are *view* types, not wire types: `@kiln/protocol` owns the wire
 * contract. They exist so the tool handlers and the `RoomClient` interface are
 * typed without depending on the protocol package before its SHA lands.
 */

import type { CardKind } from "../protocol/contract.js";

export interface CommentView {
  id: string;
  authorId: string;
  /** Agents and humans are distinguished so the model can weigh provenance. */
  authorKind: "human" | "agent";
  revisionId: string;
  createdAt: string;
  /** Raw text as stored. Never sent to a model un-framed — see comments/frame.ts. */
  body: string;
}

export interface RevisionView {
  revisionId: string;
  number: number;
  createdAt: string;
  authorId: string;
  /** "agent" revisions are never accepted without a human decision. */
  authorKind: "human" | "agent";
  content: string;
}

export interface CardView {
  cardId: string;
  roomId: string;
  kind: CardKind;
  title: string;
  acceptedRevision: RevisionView | null;
  /** Open (unaccepted) proposals, newest first. Agents may add, never accept. */
  proposals: ProposalView[];
  comments: CommentView[];
  updatedAt: string;
}

export interface ProposalView {
  proposalId: string;
  cardId: string;
  baseRevisionId: string;
  proposedBy: string;
  proposedByKind: "human" | "agent";
  createdAt: string;
  status: "open" | "accepted" | "declined" | "stale";
  summary: string;
}

export interface RoomView {
  roomId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  cards: CardView[];
}

export interface SelectionView {
  roomId: string;
  cardIds: string[];
  updatedAt: string;
  updatedBy: string;
}

export interface ReviewRequestView {
  reviewRequestId: string;
  cardId: string;
  revisionId: string;
  requestedBy: string;
  createdAt: string;
  status: "open" | "resolved" | "dismissed";
}

export interface OutcomeView {
  outcomeId: string;
  roomId: string;
  kind: "proposal" | "review" | "checks";
  status: "pending" | "accepted" | "declined" | "stale" | "passed" | "failed";
  cardId: string;
  revisionId: string | null;
  detail: string;
  updatedAt: string;
}

export interface ExportKitCard {
  cardId: string;
  kind: CardKind;
  title: string;
  acceptedRevisionId: string;
  content: string;
}

export interface ExportKit {
  roomId: string;
  generatedAt: string;
  cards: ExportKitCard[];
}
