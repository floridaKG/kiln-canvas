import { ToolFailure } from '@kiln/mcp-server';
import {
  CardType,
  MCP_TOOL_CONTRACTS,
  PlaceCardBesideOutput,
  ProposeRevisionOutput,
  PullAcceptedOutput,
  ReadObjectOutput,
  ReadOutcomeOutput,
  ReadRoomOutput,
  ReadSelectionOutput,
  RequestReviewOutput,
  type ActorIdentity,
  type Card,
  type CardContent,
  type McpToolName,
  type ObjectId,
  type ScopedToken,
} from '@kiln/protocol';
import type { ZodType } from 'zod';
import type { Authority } from '../authority.ts';
import type { Session } from '../auth.ts';
import { ApiError, forbidden, notFound } from '../errors.ts';
import { buildProjectKit } from '../export/kit.ts';
import { newCheckId, newItemId } from '../ids.ts';
import type { Repository } from '../store/repository.ts';
import { toMcpFailure } from './errors.ts';

/**
 * The call context the mcp lane's `RoomClient` passes in. It is structurally their
 * `CallContext`, so the same adapter can be injected into their transport mount
 * without an HTTP hop back to this server.
 */
export type RoomToolCallContext = {
  readonly token: ScopedToken;
  readonly actor: ActorIdentity;
  readonly signal?: AbortSignal;
};

export type RoomToolClient = {
  callTool(name: McpToolName, input: unknown, ctx: RoomToolCallContext): Promise<unknown>;
};

export type RoomToolClientDeps = {
  readonly authority: Authority;
  readonly repository: Repository;
};

function scaffoldContent(type: CardType, beside: Card): CardContent {
  switch (type) {
    case 'brief':
      return {
        type: 'brief',
        title: `Brief beside ${beside.id}`,
        bodyMarkdown: '',
        goals: [],
        constraints: [],
        openQuestions: [],
      };
    case 'prototype':
      return {
        type: 'prototype',
        title: `Prototype beside ${beside.id}`,
        source: { html: '<main id="app"></main>', css: '', js: '' },
        viewport: 'desktop',
        checkBar: [
          { kind: 'console-error', checkId: newCheckId(), label: 'No console errors', maxErrors: 0 },
        ],
      };
    case 'tasks':
      return {
        type: 'tasks',
        title: `Tasks beside ${beside.id}`,
        rows: [
          {
            id: newItemId(),
            title: 'First task',
            owner: null,
            status: 'todo',
            acceptanceCriteria: [],
          },
        ],
      };
  }
}

/**
 * In-process implementation of every MCP tool: the same `Authority` calls the REST
 * routes make, addressed by the token's room. There is no second set of rules here,
 * so a tool call can never do something the REST surface would refuse.
 */
export function createRoomToolClient(deps: RoomToolClientDeps): RoomToolClient {
  const { authority, repository } = deps;

  function sessionOf(ctx: RoomToolCallContext): Session {
    const sponsor = repository.sponsor(ctx.token.sponsorId);
    if (sponsor === null) throw forbidden('the token sponsor no longer exists in this room');
    return { token: ctx.token, actor: ctx.actor, sponsor };
  }

  function dispatch(name: McpToolName, input: unknown, ctx: RoomToolCallContext): unknown {
    const session = sessionOf(ctx);
    const roomId = ctx.token.roomId;

    switch (name) {
      case 'read_room': {
        MCP_TOOL_CONTRACTS.read_room.input.parse(input);
        const snapshot = authority.snapshot(session, roomId);
        return ReadRoomOutput.parse({
          room: snapshot.room,
          cards: snapshot.cards,
          sponsors: snapshot.sponsors,
          stale: snapshot.stale,
        });
      }
      case 'read_object': {
        const parsed = MCP_TOOL_CONTRACTS.read_object.input.parse(input);
        const card = authority.requireCard(roomId, parsed.objectId);
        authority.permit(session, 'object.read', roomId, card.ownerSponsorId);
        const revisions = repository.revisionsForObject(card.id);
        const head = revisions[revisions.length - 1];
        return ReadObjectOutput.parse({
          card,
          revisions,
          headRevisionId: head === undefined ? null : head.revisionId,
          comments: repository.comments(roomId).filter((comment) => comment.anchor.objectId === card.id),
          edges: repository
            .edges(roomId)
            .filter((edge) => edge.from.objectId === card.id || edge.to.objectId === card.id),
        });
      }
      case 'read_selection': {
        const parsed = MCP_TOOL_CONTRACTS.read_selection.input.parse(input);
        const cards: Card[] = [];
        for (const objectId of parsed.objectIds) {
          const card = repository.card(objectId);
          if (card === null || card.roomId !== roomId) continue;
          authority.permit(session, 'object.read', roomId, card.ownerSponsorId);
          cards.push(card);
        }
        const focus: ObjectId | null = cards[0]?.id ?? null;
        return ReadSelectionOutput.parse({ cards, focusObjectId: focus });
      }
      case 'place_card_beside': {
        const parsed = MCP_TOOL_CONTRACTS.place_card_beside.input.parse(input);
        const beside = authority.requireCard(roomId, parsed.besideObjectId);
        const card = authority.createCard(session, roomId, {
          content: scaffoldContent(parsed.type, beside),
          x: beside.x + beside.width + parsed.offset.x,
          y: beside.y + parsed.offset.y,
          width: 320,
          height: 240,
          zIndex: beside.zIndex + 1,
        });
        return PlaceCardBesideOutput.parse({ card });
      }
      case 'propose_revision': {
        const draft = MCP_TOOL_CONTRACTS.propose_revision.input.parse(input);
        const proposal = authority.createProposal(session, roomId, {
          draft,
          origin: { kind: 'direct' },
        });
        return ProposeRevisionOutput.parse({ proposal });
      }
      case 'request_review': {
        const parsed = MCP_TOOL_CONTRACTS.request_review.input.parse(input);
        const review = authority.requestReview(session, roomId, {
          objectId: parsed.objectId,
          revisionId: parsed.revisionId,
          reviewerSponsorId: parsed.reviewerSponsorId,
        });
        return RequestReviewOutput.parse({ review });
      }
      case 'read_outcome': {
        const parsed = MCP_TOOL_CONTRACTS.read_outcome.input.parse(input);
        const loop = repository.loop(parsed.loopId);
        if (loop === null || loop.roomId !== roomId) {
          throw notFound(`loop ${parsed.loopId} is not in room ${roomId}`);
        }
        const loopCard = authority.requireCard(roomId, loop.objectId);
        authority.permit(session, 'object.read', roomId, loopCard.ownerSponsorId);
        const variants = repository.variants(roomId).filter((variant) => variant.loopId === loop.id);
        const trials = repository.trials(roomId).filter((trial) => trial.loopId === loop.id);
        return ReadOutcomeOutput.parse({
          loop,
          variants,
          trials,
          keptRevisionIds: trials.flatMap((trial) =>
            trial.outcome.outcome === 'keep' ? [trial.outcome.producedRevisionId] : [],
          ),
        });
      }
      case 'kiln_pull_accepted': {
        const parsed = MCP_TOOL_CONTRACTS.kiln_pull_accepted.input.parse(input);
        const snapshot = authority.snapshot(session, roomId);
        return PullAcceptedOutput.parse({
          kit: buildProjectKit(snapshot, { objectIds: parsed.objectIds }),
        });
      }
    }
  }

  return {
    async callTool(name, input, ctx) {
      // The protocol's contract object is the arbiter of what this tool returns.
      const contract: { readonly output: ZodType } = MCP_TOOL_CONTRACTS[name];
      try {
        return contract.output.parse(dispatch(name, input, ctx));
      } catch (error) {
        // `HttpRoomClient` reports an authority refusal as a `ToolFailure`; the
        // in-process adapter raises the identical failure, so a tool call reads the
        // same whichever transport carried it (`not-found`, not `internal`).
        if (error instanceof ApiError) throw new ToolFailure(toMcpFailure(error).error);
        throw error;
      }
    },
  };
}
