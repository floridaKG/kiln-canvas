/**
 * Typed tool handlers.
 *
 * Handlers are pure with respect to authorization: they receive already-verified
 * `CallContext` and only ever address the room named there. They never read a
 * sponsor or room from arguments.
 *
 * Presentation rule: comment bodies are replaced by framed, sanitised blocks
 * before anything leaves the process (see comments/frame.ts).
 */

import { frameUntrustedComments, type FramedComments } from "../comments/frame.js";
import type { CallContext, RoomClient } from "../kiln/client.js";
import type {
  CardView,
  ExportKit,
  OutcomeView,
  ProposalView,
  ReviewRequestView,
  RoomView,
  SelectionView,
} from "../kiln/types.js";
import type {
  PlaceCardBesideInput,
  ProposeRevisionInput,
  PullAcceptedInput,
  ReadObjectInput,
  ReadOutcomeInput,
  ReadRoomInput,
  ReadSelectionInput,
  RequestReviewInput,
  ToolName,
} from "../protocol/contract.js";

export interface PresentedCard extends Omit<CardView, "comments"> {
  commentCount: number;
  untrustedComments: FramedComments;
}

export interface PresentedRoom extends Omit<RoomView, "cards"> {
  cards: PresentedCard[];
}

export type HandlerMap = {
  read_room: (input: ReadRoomInput, ctx: CallContext) => Promise<PresentedRoom>;
  read_object: (input: ReadObjectInput, ctx: CallContext) => Promise<PresentedCard>;
  read_selection: (input: ReadSelectionInput, ctx: CallContext) => Promise<SelectionView>;
  place_card_beside: (input: PlaceCardBesideInput, ctx: CallContext) => Promise<PresentedCard>;
  propose_revision: (input: ProposeRevisionInput, ctx: CallContext) => Promise<ProposalView>;
  request_review: (input: RequestReviewInput, ctx: CallContext) => Promise<ReviewRequestView>;
  read_outcome: (input: ReadOutcomeInput, ctx: CallContext) => Promise<OutcomeView>;
  kiln_pull_accepted: (input: PullAcceptedInput, ctx: CallContext) => Promise<ExportKit>;
};

export function presentCard(card: CardView): PresentedCard {
  const { comments, ...rest } = card;
  return {
    ...rest,
    commentCount: comments.length,
    untrustedComments: frameUntrustedComments(comments),
  };
}

export function presentRoom(room: RoomView): PresentedRoom {
  const { cards, ...rest } = room;
  return { ...rest, cards: cards.map(presentCard) };
}

export function createHandlers(client: RoomClient): HandlerMap {
  return {
    read_room: async (input, ctx) => presentRoom(await client.readRoom(input, ctx)),
    read_object: async (input, ctx) => presentCard(await client.readObject(input, ctx)),
    read_selection: async (input, ctx) => client.readSelection(input, ctx),
    place_card_beside: async (input, ctx) => presentCard(await client.placeCardBeside(input, ctx)),
    propose_revision: async (input, ctx) => client.proposeRevision(input, ctx),
    request_review: async (input, ctx) => client.requestReview(input, ctx),
    read_outcome: async (input, ctx) => client.readOutcome(input, ctx),
    kiln_pull_accepted: async (input, ctx) => client.pullAccepted(input, ctx),
  };
}

export type HandlerName = keyof HandlerMap;
export const HANDLER_NAMES: readonly ToolName[] = [
  "read_room",
  "read_object",
  "read_selection",
  "place_card_beside",
  "propose_revision",
  "request_review",
  "read_outcome",
  "kiln_pull_accepted",
] satisfies readonly ToolName[];
