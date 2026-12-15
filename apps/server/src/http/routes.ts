import {
  AgentSessionId,
  ItemId,
  RevisionId,
  LoopId,
  MCP_TOOL_NAMES,
  MergeRequestId,
  ObjectId,
  ProposalId,
  ReviewId,
  RoomId,
  type McpToolName,
} from '@kiln/protocol';
import type { Authority } from '../authority.ts';
import { manifestInvalid } from '../errors.ts';
import { authenticate, identify, type Session } from '../auth.ts';
import { forbidden, invalid, notFound } from '../errors.ts';
import type { LoopRunner } from '../loops.ts';
import { toMcpFailure } from '../mcp/errors.ts';
import type { RoomToolClient } from '../mcp/room-client.ts';
import type { MergeSynthesizer } from '../merge/synthesize.ts';
import {
  AcceptMergeBody,
  AddMemberBody,
  CompareQuery,
  CreateBranchBody,
  CreateCardBody,
  CreateEdgeBody,
  CreateInviteBody,
  CreateLoopBody,
  CreateMergeBody,
  CreateProposalBody,
  CreateRoomBody,
  CreateVariantBody,
  ForwardRippleBody,
  IssueTokenBody,
  JoinInviteBody,
  LandRevisionBody,
  McpToolCallBody,
  PinCommentBody,
  RecordDecisionBody,
  RecordReviewVerdictBody,
  RaceBody,
  RecordTrialBody,
  ScreenshotQuery,
  RequestReviewBody,
  ReplayQuery,
  RestoreRevisionBody,
  ReverseRippleBody,
  CompilePrototypeBody,
  AcceptApprovalsBody,
  ComposeSectionsBody,
  ClaimTaskBody,
  SetCardDelegateBody,
  CreateShareBody,
  type TaskRowOutcome,
  SetRowSelfServeBody,
  UpdateTaskStatusBody,
  ImportSourceBody,
  SetProviderBody,
  StatePatchBody,
  SynthesizeBody,
  TokenIntrospectionResponse,
  UpdateCardBody,
} from '../schemas.ts';
import { isRuntimeModule, runtimeManifest, runtimeSource } from '../runtime/vendor.ts';
import type { Repository } from '../store/repository.ts';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export type HandlerResult = {
  readonly status: number;
  readonly body: unknown;
  /** Only the vendored runtime sets this: it answers with module text, not JSON. */
  readonly contentType?: string;
};

export type AuthedRequest = {
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly session: Session;
  readonly bearer: string | null;
};

export type PublicRequest = {
  readonly params: Readonly<Record<string, string>>;
  readonly query: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly bearer: string | null;
};

export type AuthedRoute = {
  readonly method: HttpMethod;
  readonly segments: readonly string[];
  readonly auth: 'required';
  readonly handler: (request: AuthedRequest) => HandlerResult | Promise<HandlerResult>;
};

export type PublicRoute = {
  readonly method: HttpMethod;
  readonly segments: readonly string[];
  readonly auth: 'public';
  readonly handler: (request: PublicRequest) => HandlerResult | Promise<HandlerResult>;
};

export type Route = AuthedRoute | PublicRoute;

export type RouteDeps = {
  readonly authority: Authority;
  readonly loops: LoopRunner;
  readonly merges: MergeSynthesizer;
  readonly tools: RoomToolClient;
  readonly repository: Repository;
};

/**
 * A row operation answers 201 when it landed a revision and 202 when it is waiting for
 * the owner's decision. The caller did something in both cases, so the body says which
 * rather than the status code making a client guess.
 */
function taskOutcome(outcome: TaskRowOutcome): HandlerResult {
  return { status: outcome.status === 'applied' ? 201 : 202, body: outcome };
}

function ok(body: unknown): HandlerResult {
  return { status: 200, body };
}

function created(body: unknown): HandlerResult {
  return { status: 201, body };
}

function param(params: Readonly<Record<string, string>>, name: string): string {
  const value = params[name];
  if (value === undefined) throw invalid(`route parameter ${name} is missing`);
  return value;
}

function parseToolName(value: string): McpToolName {
  const known = MCP_TOOL_NAMES.find((name) => name === value);
  if (known === undefined) throw notFound(`unknown MCP tool "${value}"`);
  return known;
}

/**
 * The REST surface. Path parameters are parsed with the protocol id schemas, so a
 * malformed id is a 400 like any other invalid input, and each body is parsed with
 * its boundary schema before the authority sees it.
 */
export function createRoutes(deps: RouteDeps): readonly Route[] {
  const { authority, loops, merges, tools, repository } = deps;

  return [
    {
      method: 'POST',
      segments: ['rooms'],
      auth: 'public',
      handler: ({ body }) => created(authority.createRoom(CreateRoomBody.parse(body))),
    },
    {
      method: 'POST',
      segments: ['api', 'tokens', 'introspect'],
      auth: 'public',
      handler: ({ bearer }) => {
        const session = identify(repository, bearer);
        if (session === null) {
          return ok(
            TokenIntrospectionResponse.parse({
              active: false,
              token: null,
              actor: null,
              sponsor: null,
            }),
          );
        }
        return ok(
          TokenIntrospectionResponse.parse({
            active: true,
            token: session.token,
            actor: session.actor,
            sponsor: session.sponsor,
          }),
        );
      },
    },
    {
      // The mcp lane's single adaptation point: one route for every tool.
      //
      // Authentication happens inside the handler rather than in the router,
      // because a tool failure must be reported as the protocol's `McpError`
      // (with its own code and required scope), not as a REST `ErrorEnvelope`.
      method: 'POST',
      segments: ['api', 'rooms', ':roomId', 'mcp', 'tools', ':toolName'],
      auth: 'public',
      handler: async ({ params, body, bearer }) => {
        try {
          const session = authenticate(repository, bearer);
          const roomId = RoomId.parse(param(params, 'roomId'));
          if (roomId !== session.token.roomId) {
            throw forbidden(`this token is bound to room ${session.token.roomId}`);
          }
          const parsed = McpToolCallBody.parse(body);
          if (parsed.actor !== undefined && parsed.actor.sponsorId !== session.actor.sponsorId) {
            throw forbidden('the acting actor does not match the token sponsor');
          }
          const name = parseToolName(param(params, 'toolName'));
          return ok(await tools.callTool(name, parsed.input, { token: session.token, actor: session.actor }));
        } catch (error) {
          const failure = toMcpFailure(error);
          return { status: failure.status, body: failure.error };
        }
      },
    },
    {
      method: 'GET',
      segments: ['rooms', ':roomId'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(authority.snapshot(session, RoomId.parse(param(params, 'roomId')))),
    },
    {
      method: 'GET',
      segments: ['rooms', ':roomId', 'history'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(authority.history(session, RoomId.parse(param(params, 'roomId')))),
    },
    {
      // Two revisions of one card, or one proposal against the revision it was drafted
      // on. The typed diff is computed server-side, so every client renders the same
      // entries rather than re-deriving them from two payloads.
      method: 'GET',
      segments: ['rooms', ':roomId', 'compare'],
      auth: 'required',
      handler: ({ params, query, session }) =>
        ok(
          authority.compare(
            session,
            RoomId.parse(param(params, 'roomId')),
            CompareQuery.parse(query),
          ),
        ),
    },
    {
      method: 'GET',
      segments: ['rooms', ':roomId', 'export'],
      auth: 'required',
      handler: ({ params, session, query }) => {
        // The same answer the MCP tool gives: the kit, the manifest to keep, and — when
        // `since` names a manifest — only what moved, with the changelog that says so.
        const since = query['since'];
        let manifest: unknown;
        if (since !== undefined) {
          try {
            manifest = JSON.parse(since);
          } catch {
            throw manifestInvalid('`since` is not JSON: pass the manifest a previous pull returned');
          }
        }
        return ok(
          authority.pullAccepted(session, RoomId.parse(param(params, 'roomId')), {
            ...(since === undefined ? {} : { since: manifest }),
          }),
        );
      },
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'members'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.addMember(
            session,
            RoomId.parse(param(params, 'roomId')),
            AddMemberBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'tokens'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.issueAgentToken(
            session,
            RoomId.parse(param(params, 'roomId')),
            IssueTokenBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'invites'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.createInvite(
            session,
            RoomId.parse(param(params, 'roomId')),
            CreateInviteBody.parse(body),
          ),
        ),
    },
    {
      // The owner's view of every link the room minted, with what is left of each: what
      // an "N of M used" chip reads, and what the demo seeder reuses a code from.
      method: 'GET',
      segments: ['rooms', ':roomId', 'invites'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(authority.listInvites(session, RoomId.parse(param(params, 'roomId')))),
    },
    {
      // The kill switch for a leaked code: the owner stops an unredeemed link.
      method: 'DELETE',
      segments: ['rooms', ':roomId', 'invites', ':code'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(
          authority.revokeInvite(
            session,
            RoomId.parse(param(params, 'roomId')),
            param(params, 'code'),
          ),
        ),
    },
    {
      // Public by design: the joiner has no token yet, and the code is what proves the
      // owner invited them. The answer carries the joiner's own token, never the
      // owner's.
      method: 'POST',
      segments: ['invites', ':code', 'join'],
      auth: 'public',
      handler: ({ params, body }) =>
        created(authority.joinInvite(param(params, 'code'), JoinInviteBody.parse(body))),
    },
    {
      // TSX to runnable ES module, with the vendored runtime as its only allowed import.
      // A compile failure is a 400 carrying the diagnostics, not an exception.
      method: 'POST',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'compile'],
      auth: 'required',
      handler: async ({ params, body, session }) => {
        const result = await authority.compilePrototype(
          session,
          RoomId.parse(param(params, 'roomId')),
          ObjectId.parse(param(params, 'objectId')),
          CompilePrototypeBody.parse(body ?? {}),
        );
        return result.status === 'failed' ? { status: 400, body: result } : ok(result);
      },
    },
    {
      // Drop what the team already has into the room: a pasted PRD, a page fetched
      // server-side under the SSRF rules, or a note. Lands a brief and a prototype
      // drafted from it, or the brief alone with a named reason.
      method: 'POST',
      segments: ['rooms', ':roomId', 'import'],
      auth: 'required',
      handler: async ({ params, body, session }) =>
        created(
          await authority.importSource(
            session,
            RoomId.parse(param(params, 'roomId')),
            ImportSourceBody.parse(body ?? {}),
          ),
        ),
    },
    {
      // What a prototype revision is made of: the sections a compose can name.
      method: 'GET',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'revisions', ':revisionId', 'sections'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(
          authority.sections(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
            RevisionId.parse(param(params, 'revisionId')),
          ),
        ),
    },
    {
      // Compose a candidate from chosen sections of two branches. It measures and stores
      // the candidate; it never accepts, so a human still decides.
      method: 'POST',
      segments: ['rooms', ':roomId', 'merges', ':mergeId', 'compose'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        ok(
          merges.composeSections(
            session,
            RoomId.parse(param(params, 'roomId')),
            MergeRequestId.parse(param(params, 'mergeId')),
            ComposeSectionsBody.parse(body),
          ),
        ),
    },
    {
      // The owner's backlog, ordered by readiness: passing checks first, then no
      // checks, then failing, and never a stale proposal as ready.
      method: 'GET',
      segments: ['rooms', ':roomId', 'approvals'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(authority.approvals(session, RoomId.parse(param(params, 'roomId')))),
    },
    {
      // Accept exactly the ready ones, in one transaction, with a reason for the rest.
      // A human is the only caller: an agent is refused before any id is read.
      method: 'POST',
      segments: ['rooms', ':roomId', 'approvals', 'accept'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        ok(
          authority.acceptApprovals(
            session,
            RoomId.parse(param(params, 'roomId')),
            AcceptApprovalsBody.parse(body),
          ),
        ),
    },
    {
      // The card owner names the human who may decide this card's proposals. The
      // hand-over is appended to a log, never rewritten.
      method: 'PUT',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'delegate'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        ok(
          authority.setCardDelegate(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
            SetCardDelegateBody.parse(body),
          ),
        ),
    },
    {
      // A row of a tasks card, worked without touching the rest of the card: a claim
      // is row-scoped, so two agents on two rows do not collide on one base revision.
      method: 'POST',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'tasks', ':rowId', 'claim'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        taskOutcome(
          authority.claimTask(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
            ItemId.parse(param(params, 'rowId')),
            ClaimTaskBody.parse(body ?? {}),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'tasks', ':rowId', 'status'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        taskOutcome(
          authority.updateTaskStatus(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
            ItemId.parse(param(params, 'rowId')),
            UpdateTaskStatusBody.parse(body ?? {}),
          ),
        ),
    },
    {
      // The card owner loosens one row: claim and status on it need no approval.
      method: 'POST',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'tasks', ':rowId', 'self-serve'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        taskOutcome(
          authority.setRowSelfServe(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
            ItemId.parse(param(params, 'rowId')),
            SetRowSelfServeBody.parse(body ?? {}),
          ),
        ),
    },
    {
      // The owner's decision on a row-scoped proposal. Approving is human-only, so an
      // agent is refused here even holding every scope.
      method: 'POST',
      segments: ['rooms', ':roomId', 'proposals', ':proposalId', 'land'],
      auth: 'required',
      handler: ({ params, session }) =>
        taskOutcome(
          authority.landRowProposal(
            session,
            RoomId.parse(param(params, 'roomId')),
            ProposalId.parse(param(params, 'proposalId')),
          ),
        ),
    },
    {
      // A preview link for one card: a token that reads that card and pins a comment
      // on it, and is refused for everything else by the protocol's share rule.
      method: 'POST',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'share'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.shareCard(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
            CreateShareBody.parse(body ?? {}),
          ),
        ),
    },
    {
      // Ending the link deletes the token row, so the next call with it is a 401.
      method: 'DELETE',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'share', ':tokenId'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(
          authority.revokeShare(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
            param(params, 'tokenId'),
          ),
        ),
    },
    {
      // What /p/:roomId/:cardId renders: the card, its head revision, its comments.
      // A member reads it as themselves; a share token reads only the card it names.
      method: 'GET',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'preview'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(
          authority.sharePreview(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
          ),
        ),
    },
    {
      // The vendored browser runtime: React, its renderers, Recharts and lucide, bundled
      // by this server so a sandboxed prototype has no CDN dependency at all.
      method: 'GET',
      segments: ['runtime', ':module'],
      auth: 'public',
      handler: async ({ params }) => {
        const name = param(params, 'module');
        if (!isRuntimeModule(name)) throw notFound(`no vendored runtime module "${name}"`);
        const source = await runtimeSource(name);
        return {
          status: 200,
          body: source,
          contentType: 'text/javascript; charset=utf-8',
        };
      },
    },
    {
      // A runtime module whose own path has a slash in it: `react-dom/client`,
      // `react/jsx-runtime`. The router matches on segments, so this is the same route
      // one segment longer rather than a wildcard.
      method: 'GET',
      segments: ['runtime', ':module', ':submodule'],
      auth: 'public',
      handler: async ({ params }) => {
        const name = `${param(params, 'module')}/${param(params, 'submodule')}`;
        if (!isRuntimeModule(name)) throw notFound(`no vendored runtime module "${name}"`);
        const source = await runtimeSource(name);
        return {
          status: 200,
          body: source,
          contentType: 'text/javascript; charset=utf-8',
        };
      },
    },
    {
      method: 'GET',
      segments: ['runtime'],
      auth: 'public',
      handler: () => ok(runtimeManifest()),
    },
    {
      // The live state a prototype's controls write. Members write it, the observer role
      // is refused by the role table, and the bounds are refused before anything lands.
      method: 'PUT',
      segments: ['rooms', ':roomId', 'state'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        ok(
          authority.applyState(
            session,
            RoomId.parse(param(params, 'roomId')),
            StatePatchBody.parse(body),
          ),
        ),
    },
    {
      method: 'GET',
      segments: ['rooms', ':roomId', 'state'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(authority.state(session, RoomId.parse(param(params, 'roomId')))),
    },
    {
      // The room's own generation endpoint. Owner-only, and the key is write-only: it
      // is accepted here and never appears in an answer.
      method: 'PUT',
      segments: ['rooms', ':roomId', 'provider'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        ok(
          authority.setProvider(
            session,
            RoomId.parse(param(params, 'roomId')),
            SetProviderBody.parse(body),
          ),
        ),
    },
    {
      method: 'GET',
      segments: ['rooms', ':roomId', 'provider'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(authority.provider(session, RoomId.parse(param(params, 'roomId')))),
    },
    {
      // Time travel: the room as of a sequence, for a canvas scrubber.
      method: 'GET',
      segments: ['rooms', ':roomId', 'replay'],
      auth: 'required',
      handler: ({ params, query, session }) => {
        const { seq } = ReplayQuery.parse(query);
        return ok(authority.replay(session, RoomId.parse(param(params, 'roomId')), seq));
      },
    },
    {
      // The owner's "connected agents" panel: what is connected, for whom, until when.
      method: 'GET',
      segments: ['rooms', ':roomId', 'agents'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(authority.listAgents(session, RoomId.parse(param(params, 'roomId')))),
    },
    {
      // Revoke deletes the session's tokens, so the next request with one is a 401.
      method: 'DELETE',
      segments: ['rooms', ':roomId', 'agents', ':agentSessionId'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(
          authority.revokeAgent(
            session,
            RoomId.parse(param(params, 'roomId')),
            AgentSessionId.parse(param(params, 'agentSessionId')),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'cards'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.createCard(
            session,
            RoomId.parse(param(params, 'roomId')),
            CreateCardBody.parse(body),
          ),
        ),
    },
    {
      method: 'PATCH',
      segments: ['rooms', ':roomId', 'cards', ':objectId'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        ok(
          authority.updateCard(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
            UpdateCardBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'revisions'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.landRevision(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
            LandRevisionBody.parse(body),
          ),
        ),
    },
    {
      // One card's own chain, in seq order: the list of points a human can restore to.
      method: 'GET',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'history'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(
          authority.cardHistory(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
          ),
        ),
    },
    {
      // Restore by appending: the old payload comes back as a new head revision.
      method: 'POST',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'restore'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.restoreRevision(
            session,
            RoomId.parse(param(params, 'roomId')),
            ObjectId.parse(param(params, 'objectId')),
            RestoreRevisionBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'branches'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.createBranch(
            session,
            RoomId.parse(param(params, 'roomId')),
            CreateBranchBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'edges'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.createEdge(
            session,
            RoomId.parse(param(params, 'roomId')),
            CreateEdgeBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'proposals'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.createProposal(
            session,
            RoomId.parse(param(params, 'roomId')),
            CreateProposalBody.parse(body),
          ),
        ),
    },
    {
      // One click on a moved brief: the server finds every stale dependent, drafts a
      // real change to that dependent's own content and persists one proposal per edge.
      // 201 when at least one row was written, 200 when the same ripples already exist.
      method: 'POST',
      segments: ['rooms', ':roomId', 'ripples', 'forward'],
      auth: 'required',
      handler: async ({ params, body, session }) => {
        const result = await authority.forwardRipple(
          session,
          RoomId.parse(param(params, 'roomId')),
          ForwardRippleBody.parse(body),
        );
        return result.createdProposalIds.length > 0 ? created(result) : ok(result);
      },
    },
    {
      // A stale proposal is not a dead end: the author (or the card's owner) re-bases it
      // onto the head in one call. A genuine content conflict is a 409 carrying the
      // sections both sides moved, and writes nothing.
      method: 'POST',
      segments: ['rooms', ':roomId', 'proposals', ':proposalId', 'rebase'],
      auth: 'required',
      handler: ({ params, session }) => {
        const result = authority.rebaseProposal(
          session,
          RoomId.parse(param(params, 'roomId')),
          ProposalId.parse(param(params, 'proposalId')),
        );
        return 'type' in result && result.type === 'rebase-conflict'
          ? { status: 409, body: result }
          : ok(result);
      },
    },
    {
      // A pin comment promoted back to the brief and tasks cards that drove the card.
      method: 'POST',
      segments: ['rooms', ':roomId', 'ripples', 'reverse'],
      auth: 'required',
      handler: async ({ params, body, session }) => {
        const result = await authority.reverseRipple(
          session,
          RoomId.parse(param(params, 'roomId')),
          ReverseRippleBody.parse(body),
        );
        return result.createdProposalIds.length > 0 ? created(result) : ok(result);
      },
    },
    {
      // Scoped to the caller's sponsor: nothing outside it is ever in the answer.
      method: 'GET',
      segments: ['rooms', ':roomId', 'attention'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(authority.attention(session, RoomId.parse(param(params, 'roomId')))),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'comments'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.pinComment(
            session,
            RoomId.parse(param(params, 'roomId')),
            PinCommentBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'reviews'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.requestReview(
            session,
            RoomId.parse(param(params, 'roomId')),
            RequestReviewBody.parse(body),
          ),
        ),
    },
    {
      method: 'PATCH',
      segments: ['rooms', ':roomId', 'reviews', ':reviewId'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        ok(
          authority.recordReviewVerdict(
            session,
            RoomId.parse(param(params, 'roomId')),
            ReviewId.parse(param(params, 'reviewId')),
            RecordReviewVerdictBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'decisions'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.recordDecision(
            session,
            RoomId.parse(param(params, 'roomId')),
            RecordDecisionBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'merges'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          authority.createMerge(
            session,
            RoomId.parse(param(params, 'roomId')),
            CreateMergeBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'merges', ':mergeId', 'accept'],
      auth: 'required',
      handler: ({ params, body, session }) => {
        // Parsed even though it carries nothing: a body with content is a 400, so an
        // agent or a client cannot mistake its own payload for the promoted candidate.
        AcceptMergeBody.parse(body ?? {});
        return ok(
          authority.acceptMerge(
            session,
            RoomId.parse(param(params, 'roomId')),
            MergeRequestId.parse(param(params, 'mergeId')),
          ),
        );
      },
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'loops'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          loops.createLoop(
            session,
            RoomId.parse(param(params, 'roomId')),
            CreateLoopBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'loops', ':loopId', 'trials'],
      auth: 'required',
      handler: async ({ params, body, session }) =>
        created(
          await loops.recordTrial(
            session,
            RoomId.parse(param(params, 'roomId')),
            LoopId.parse(param(params, 'loopId')),
            RecordTrialBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'loops', ':loopId', 'variants'],
      auth: 'required',
      handler: ({ params, body, session }) =>
        created(
          loops.createVariant(
            session,
            RoomId.parse(param(params, 'roomId')),
            LoopId.parse(param(params, 'loopId')),
            CreateVariantBody.parse(body),
          ),
        ),
    },
    {
      // The score frontier: each measured variant with its parent and its trial order,
      // and the running best at that point, so a client plots without recomputing.
      method: 'GET',
      segments: ['rooms', ':roomId', 'loops', ':loopId', 'frontier'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(
          loops.frontier(
            session,
            RoomId.parse(param(params, 'roomId')),
            LoopId.parse(param(params, 'loopId')),
          ),
        ),
    },
    {
      // What a revision looked like when the browser measured it. A shot is a room read;
      // a missing one is a named 404, never an empty 200.
      method: 'GET',
      segments: ['rooms', ':roomId', 'cards', ':objectId', 'revisions', ':revisionId', 'screenshot'],
      auth: 'required',
      handler: ({ params, query, session }) => {
        const shot = authority.screenshot(
          session,
          RoomId.parse(param(params, 'roomId')),
          ObjectId.parse(param(params, 'objectId')),
          RevisionId.parse(param(params, 'revisionId')),
          ScreenshotQuery.parse(query).viewport,
        );
        return {
          status: 200,
          body: shot.bytes,
          contentType: shot.contentType,
        };
      },
    },
    {
      method: 'GET',
      segments: ['rooms', ':roomId', 'loops', ':loopId'],
      auth: 'required',
      handler: ({ params, session }) =>
        ok(
          loops.loopTree(
            session,
            RoomId.parse(param(params, 'roomId')),
            LoopId.parse(param(params, 'loopId')),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'merges', ':mergeId', 'synthesize'],
      auth: 'required',
      handler: async ({ params, body, session }) =>
        ok(
          await merges.synthesize(
            session,
            RoomId.parse(param(params, 'roomId')),
            MergeRequestId.parse(param(params, 'mergeId')),
            SynthesizeBody.parse(body),
          ),
        ),
    },
    {
      method: 'POST',
      segments: ['rooms', ':roomId', 'loops', ':loopId', 'race'],
      auth: 'required',
      handler: async ({ params, body, session }) =>
        created(
          await loops.race(
            session,
            RoomId.parse(param(params, 'roomId')),
            LoopId.parse(param(params, 'loopId')),
            RaceBody.parse(body),
          ),
        ),
    },
  ];
}

export type RouteMatch = {
  readonly route: Route;
  readonly params: Readonly<Record<string, string>>;
};

export function matchRoute(
  routes: readonly Route[],
  method: string,
  segments: readonly string[],
): RouteMatch | null {
  for (const route of routes) {
    if (route.method !== method) continue;
    if (route.segments.length !== segments.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (const [index, pattern] of route.segments.entries()) {
      const actual = segments[index];
      if (actual === undefined) {
        matched = false;
        break;
      }
      if (pattern.startsWith(':')) {
        params[pattern.slice(1)] = actual;
        continue;
      }
      if (pattern !== actual) {
        matched = false;
        break;
      }
    }
    if (matched) return { route, params };
  }
  return null;
}
