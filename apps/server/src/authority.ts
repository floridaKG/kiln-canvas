import {
  AgentSession,
  AgentSessionId,
  BriefContent,
  PrototypeContent,
  RevisionSource,
  TaskStatus,
  applyRowChange,
  AttentionEntry,
  CheckResult,
  CheckRun,
  CheckSuite,
  AttentionReport,
  ATTENTION_ENTRY_ORDER,
  Branch,
  CausalEdge,
  CherryPickRequest,
  Decision,
  PinComment,
  Proposal,
  ProposalComparison,
  ReviewRequest,
  Revision,
  RevisionComparison,
  RippleResponse,
  Room,
  RoomMembership,
  RoomSnapshot,
  ScopedToken,
  Sponsor,
  diffCardContent,
  evaluateStaleness,
  type RebaseConflict,
  validateRevisionChain,
  STATE_LIMITS,
  mergeCardContent,
  scopesForRole,
  RoomState,
  type StateEntry,
  type StatePatch,
  type AttentionEntryKind,
  type CapabilityAction,
  type Card,
  type CommentAnchor,
  type DecisionKind,
  type HumanActor,
  type IsoDateTime,
  type MergeRequestId,
  type ObjectId,
  type ProposalId,
  type BriefCard,
  type ItemId,
  type ProposalOrigin,
  type RowScope,
  TasksContent,
  type PrototypeCard,
  type ReviewId,
  type RevisionId,
  type RoomId,
  type RoomSeq,
  type Scope,
  SharedRevisionPayload,
  type SponsorId,
} from '@kiln/protocol';
import {
  authorize,
  hashTokenSecret,
  requireHuman,
  requireMembership,
  requireRoleAllows,
  type Session,
} from './auth.ts';
import { staticCheckEvaluator } from './checks/evaluator.ts';
import { createHash } from 'node:crypto';
import { afterSeconds, now } from './clock.ts';
import {
  conflict,
  forbidden,
  invalid,
  notFound,
  staleBaseConflict,
  stateLimit,
  unauthorized,
  alreadyImported,
  importLimit,
  manifestForeignRoom,
  manifestInvalid,
  manifestUnknownRevision,
} from './errors.ts';
import { inviteSponsorIdentity, newInviteCode } from './invites.ts';
import { compileTsx, type CompileDiagnostic } from './runtime/compile.ts';
import { sectionIndexOf } from './merge/sections.ts';
import { buildKitDelta, buildKitManifest, buildProjectKit } from './export/kit.ts';
import {
  newAgentSessionId,
  newBranchId,
  newCommentId,
  newDecisionId,
  newDelegateId,
  newEdgeId,
  newMergeRequestId,
  newObjectId,
  newProposalId,
  newReviewId,
  newRunId,
  newSuiteId,
  newRebaseId,
  newRevisionId,
  newRoomId,
  newSponsorId,
  newTokenId,
  newTokenSecret,
} from './ids.ts';
import {
  deterministicRipplePayload,
  type RippleDraftRequest,
  type RippleDrafter,
} from './generation/ripple.ts';
import type { RoomHub } from './realtime/hub.ts';
import { forwardRippleOrigin, reverseRippleOrigin } from './ripple.ts';
import {
  DEFAULT_ROOM_SETTINGS,
  CardHistoryResponse,
  ConnectedAgent,
  ConnectedAgentList,
  CompileFailure,
  CompiledPrototype,
  InviteResponse,
  InviteListResponse,
  InviteRevocationResponse,
  JoinedInviteResponse,
  RestoreResponse,
  RoomProviderResponse,
  RebaseResponse,
  RoomStateResponse,
  RevokedAgentResponse,
  type AddMemberBody,
  type AddedMemberResponse,
  type CompareQuery,
  type CreateBranchBody,
  type CreateCardBody,
  type CreateEdgeBody,
  type CreateInviteBody,
  type CompilePrototypeBody,
  type CreateMergeBody,
  type CreateProposalBody,
  type CreateRoomBody,
  type ForwardRippleBody,
  type JoinInviteBody,
  ApprovalQueue,
  type AcceptApprovalsBody,
  AcceptApprovalsResponse,
  CardPreviewResponse,
  CardDelegateResponse,
  PrototypeSectionIndex,
  type ClaimTaskBody,
  PullAcceptedOutput,
  type CreateShareBody,
  type CreatedRoomResponse,
  ImportResponse,
  type ImportSourceBody,
  type IssuedTokenResponse,
  type IssueTokenBody,
  type LandRevisionBody,
  type PinCommentBody,
  type RecordDecisionBody,
  type RecordReviewVerdictBody,
  type RequestReviewBody,
  type RestoreRevisionBody,
  type ReverseRippleBody,
  type RoomHistoryResponse,
  type SetCardDelegateBody,
  type SetRowSelfServeBody,
  ShareGrantResponse,
  ShareRevocationResponse,
  type TaskRowOutcome,
  type UpdateTaskStatusBody,
  type SetProviderBody,
  type UpdateCardBody,
} from './schemas.ts';
import type { CardPlacement, Repository } from './store/repository.ts';
import { MAX_TEXT_CHARS, fetchImportSource } from './import/source.ts';
import { briefContentFrom, importedCheckBar, seedSourceFrom } from './import/draft.ts';
import { VariantGenerationError, type ProposedVariant } from './generation/seam.ts';
import type { VariantGeneratorFor } from './generation/room-provider.ts';
import {
  assembleCard,
  effectiveInviteUses,
  type StoredProposalRebase,
  type StoredScreenshot,
  type CardPlacementInput,
  type StoredToken,
} from './store/rows.ts';

const TOKEN_TTL_SECONDS = 12 * 60 * 60;

/** An invite link is valid for a week unless the owner says otherwise. */
const INVITE_TTL_SECONDS = 7 * 24 * 60 * 60;

/** A preview link is valid for a week by default: an email must not be a grant. */
const SHARE_TTL_SECONDS = 7 * 24 * 60 * 60;

/** What a share token may ever carry. No role carries these two together. */
const SHARE_SCOPES = ['object:read', 'comment:pin'] as const;

/** The name a preview guest posts under when the sharer does not give one. */
const DEFAULT_SHARE_DISPLAY_NAME = 'Preview guest';

/**
 * `keep`/`discard` close an autoresearch trial, which the loop surface records;
 * the other three are the promotion acts the capability model names.
 */
const DECISION_ACTIONS: Record<DecisionKind, CapabilityAction | null> = {
  approve: 'revision.approve',
  decline: 'revision.decline',
  restore: 'revision.restore',
  keep: null,
  discard: null,
};

type MintedToken = {
  readonly secret: string;
  readonly secretHash: string;
  readonly stored: StoredToken;
};

/**
 * Room authority: every rule that decides *whether* and *what* may change lives
 * here, so the HTTP routes and the WebSocket session are both thin adapters over
 * one implementation. Writes persist first and broadcast second through the hub.
 */
export class Authority {
  private readonly repository: Repository;
  private readonly hub: RoomHub;
  private readonly drafter: RippleDrafter;
  /** The same per-room seam the race uses, so an import drafts like a race does. */
  private readonly generatorFor: VariantGeneratorFor;

  constructor(
    repository: Repository,
    hub: RoomHub,
    drafter: RippleDrafter,
    generatorFor: VariantGeneratorFor,
  ) {
    this.repository = repository;
    this.hub = hub;
    this.drafter = drafter;
    this.generatorFor = generatorFor;
  }

  // --- bootstrap ------------------------------------------------------------

  /** Unauthenticated by design: this call is what mints the first token. */
  createRoom(input: CreateRoomBody): CreatedRoomResponse {
    const createdAt = now();
    const sponsor = Sponsor.parse({
      id: newSponsorId(),
      displayName: input.owner.displayName,
      color: input.owner.color,
      badge: input.owner.badge,
    });
    const room = Room.parse({
      id: newRoomId(),
      name: input.name,
      ownerSponsorId: sponsor.id,
      memberSponsorIds: [sponsor.id],
      privacyMode: 'shared',
      settings: input.settings ?? DEFAULT_ROOM_SETTINGS,
      createdAt,
    });
    const membership = RoomMembership.parse({
      roomId: room.id,
      sponsorId: sponsor.id,
      role: 'owner',
      joinedAt: createdAt,
    });
    const minted = this.mintToken({
      roomId: room.id,
      sponsorId: sponsor.id,
      scopes: scopesForRole(membership.role),
      actor: { kind: 'human', sponsorId: sponsor.id },
      issuedAt: createdAt,
      ttlSeconds: TOKEN_TTL_SECONDS,
    });
    this.repository.transaction(() => {
      this.repository.insertSponsor(sponsor);
      this.repository.insertRoom(room);
      this.repository.insertMember(membership);
      this.repository.insertToken(minted.secretHash, minted.stored);
    });
    return { room, sponsor, token: minted.secret, scopedToken: minted.stored.token };
  }

  // --- membership and tokens ------------------------------------------------

  addMember(session: Session, roomId: RoomId, input: AddMemberBody): AddedMemberResponse {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    this.requireOwner(session, room, 'add members');
    const joinedAt = now();
    const sponsor = Sponsor.parse({
      id: newSponsorId(),
      displayName: input.displayName,
      color: input.color,
      badge: input.badge,
    });
    const membership = RoomMembership.parse({
      roomId,
      sponsorId: sponsor.id,
      role: input.role,
      joinedAt,
    });
    const minted = this.mintToken({
      roomId,
      sponsorId: sponsor.id,
      scopes: scopesForRole(membership.role),
      actor: { kind: 'human', sponsorId: sponsor.id },
      issuedAt: joinedAt,
      ttlSeconds: TOKEN_TTL_SECONDS,
    });
    this.repository.transaction(() => {
      this.repository.insertSponsor(sponsor);
      this.repository.insertMember(membership);
      this.repository.insertToken(minted.secretHash, minted.stored);
    });
    return { sponsor, membership, token: minted.secret, scopedToken: minted.stored.token };
  }

  /**
   * "Connect My Agent": the token belongs to the issuing human, acts as an agent
   * session for them, and can never carry a scope past the human-only guard. The
   * sponsor's role caps the request: an observer may connect a read-only agent, and a
   * request for more is refused by name rather than quietly narrowed, so the caller
   * never believes it holds a capability it does not have.
   */
  issueAgentToken(session: Session, roomId: RoomId, input: IssueTokenBody): IssuedTokenResponse {
    this.permit(session, 'room.read', roomId, this.requireRoom(roomId).ownerSponsorId);
    const human = requireHuman(session, 'issuing an agent token');
    const role = this.requireMembership(roomId, human.sponsorId).role;
    const ceiling = scopesForRole(role);
    const overreach = input.scopes.filter((scope) => !ceiling.includes(scope));
    if (overreach.length > 0) {
      throw forbidden(
        `agent token denied for role ${role} ${human.sponsorId}: role-scope-ceiling (cannot carry ${overreach.join(', ')})`,
        overreach[0] ?? null,
      );
    }
    const issuedAt = now();
    const agentSession = AgentSession.parse({
      id: newAgentSessionId(),
      agentLabel: input.agentLabel,
      sponsorId: human.sponsorId,
      roomId,
      startedAt: issuedAt,
    });
    const minted = this.mintToken({
      roomId,
      sponsorId: human.sponsorId,
      scopes: input.scopes,
      actor: {
        kind: 'agent',
        sponsorId: human.sponsorId,
        agentSessionId: agentSession.id,
      },
      issuedAt,
      ttlSeconds: input.ttlSeconds ?? TOKEN_TTL_SECONDS,
    });
    this.repository.transaction(() => {
      this.repository.insertAgentSession(agentSession);
      this.repository.insertToken(minted.secretHash, minted.stored);
    });
    return { token: minted.secret, scopedToken: minted.stored.token, agentSession };
  }

  // --- invites --------------------------------------------------------------

  /**
   * The owner mints a link, not a token. The code carries the role it confers and a
   * bounded number of redemptions — one unless the owner asks for more — so a link
   * that leaks into a chat history is worth that many joins by whoever holds it and
   * hands over nobody's identity.
   */
  createInvite(session: Session, roomId: RoomId, input: CreateInviteBody): InviteResponse {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    const human = this.requireOwner(session, room, 'create an invite');
    const createdAt = now();
    const code = newInviteCode();
    const expiresAt = afterSeconds(createdAt, input.ttlSeconds ?? INVITE_TTL_SECONDS);
    const maxUses = input.maxUses ?? 1;
    this.repository.insertInvite({
      code,
      roomId,
      role: input.role,
      createdBy: human.sponsorId,
      createdAt,
      expiresAt,
      usedAt: null,
      usedBy: null,
      revokedAt: null,
      maxUses,
      uses: 0,
    });
    return InviteResponse.parse({ code, role: input.role, expiresAt, maxUses, uses: 0 });
  }

  /**
   * The owner's view of every link the room minted: what each confers, how much of it is
   * left, and whether it is dead. `uses` is the effective count, so a legacy single-use
   * row that carries only a `used_at` cannot read as unspent.
   */
  listInvites(session: Session, roomId: RoomId): InviteListResponse {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    this.requireOwner(session, room, 'list the room\'s links');
    return InviteListResponse.parse({
      invites: this.repository.invitesForRoom(roomId).map((invite) => ({
        code: invite.code,
        role: invite.role,
        maxUses: invite.maxUses,
        uses: effectiveInviteUses(invite),
        expiresAt: invite.expiresAt,
        usedAt: invite.usedAt,
        revokedAt: invite.revokedAt,
      })),
    });
  }

  /**
   * The owner's kill switch for a code that leaked. It works until the code is spent: a
   * single-use code that was already redeemed is a 409 (that code is a record of one
   * join, and the joiner is removed by membership), while a multi-use code with
   * redemptions left is still a live invitation and can be cut off mid-run.
   */
  revokeInvite(session: Session, roomId: RoomId, code: string): InviteRevocationResponse {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    this.requireOwner(session, room, 'revoke an invite');
    const invite = this.repository.invite(code);
    if (invite === null || invite.roomId !== roomId) {
      throw notFound(`invite ${code} is not in room ${roomId}`);
    }
    if (effectiveInviteUses(invite) >= invite.maxUses) {
      throw conflict(
        `invite ${code} was already used ${effectiveInviteUses(invite)} of ${invite.maxUses} times`,
      );
    }
    if (invite.revokedAt !== null) {
      return InviteRevocationResponse.parse({ code, revokedAt: invite.revokedAt });
    }
    const revokedAt = now();
    this.repository.revokeInvite(code, revokedAt);
    return InviteRevocationResponse.parse({ code, revokedAt });
  }

  /**
   * Redeeming a code creates the joiner as their own sponsor with the invite's role,
   * and answers with a token minted for them. The redemption count and the sponsor are
   * written inside one `BEGIN IMMEDIATE` transaction, so a code with N redemptions
   * admits exactly N joins and a refused one writes nobody.
   */
  joinInvite(code: string, input: JoinInviteBody): JoinedInviteResponse {
    const invite = this.repository.invite(code);
    if (invite === null) throw notFound(`invite ${code} does not exist`);
    if (effectiveInviteUses(invite) >= invite.maxUses) {
      throw conflict(
        `invite ${code} was already used ${effectiveInviteUses(invite)} of ${invite.maxUses} times`,
      );
    }
    const joinedAt = now();
    if (Date.parse(invite.expiresAt) <= Date.parse(joinedAt)) {
      throw conflict(`invite ${code} expired at ${invite.expiresAt}`);
    }
    if (invite.revokedAt !== null) {
      throw conflict(`invite ${code} was revoked at ${invite.revokedAt}`);
    }
    const room = this.requireRoom(invite.roomId);
    // Everything that reads room state to build the joiner happens inside the
    // transaction: `BEGIN IMMEDIATE` serializes the writers, so a second join cannot
    // derive the same badge from a roster that does not yet include the first, and the
    // redemption count it reads is the one the winner committed.
    const joined = this.repository.transaction(() => {
      // Re-read under the write lock: this read, not the one above, is what decides a
      // race, and it is the single exhaustion check that a concurrent join cannot pass.
      const current = this.repository.invite(code);
      if (current === null) throw notFound(`invite ${code} does not exist`);
      if (current.revokedAt !== null) {
        throw conflict(`invite ${code} was revoked at ${current.revokedAt}`);
      }
      if (effectiveInviteUses(current) >= current.maxUses) {
        throw conflict(
          `invite ${code} was already used ${effectiveInviteUses(current)} of ${current.maxUses} times`,
        );
      }
      const sponsorId = newSponsorId();
      const identity = inviteSponsorIdentity(
        input.displayName,
        this.repository.sponsorsForRoom(room.id),
      );
      const sponsor = Sponsor.parse({
        id: sponsorId,
        displayName: input.displayName,
        color: identity.color,
        badge: identity.badge,
      });
      const membership = RoomMembership.parse({
        roomId: room.id,
        sponsorId,
        role: invite.role,
        joinedAt,
      });
      const minted = this.mintToken({
        roomId: room.id,
        sponsorId,
        scopes: scopesForRole(invite.role),
        actor: { kind: 'human', sponsorId },
        issuedAt: joinedAt,
        ttlSeconds: TOKEN_TTL_SECONDS,
      });
      this.repository.insertSponsor(sponsor);
      this.repository.insertMember(membership);
      this.repository.insertToken(minted.secretHash, minted.stored);
      // The redemption is counted here, with the sponsor it created, so `used_by` names
      // the first person through the link rather than an id nobody was ever given.
      this.repository.redeemInvite(code, joinedAt, sponsorId);
      return { sponsor, membership, minted };
    });
    return JoinedInviteResponse.parse({
      room: this.requireRoom(room.id),
      sponsor: joined.sponsor,
      membership: joined.membership,
      token: joined.minted.secret,
      scopedToken: joined.minted.stored.token,
    });
  }

  /**
   * A proposal's payload is a draft, so it can be re-based in place. The re-base log is
   * append-only, so the draft as it stood at the boundary is the proposal row with every
   * later re-base undone: the newest re-base at or before the boundary names the payload
   * and base of that moment, and a proposal with none is still its original self.
   */
  private replayProposals(roomId: RoomId, seq: number, at: IsoDateTime): readonly Proposal[] {
    // Each re-base records both sides, so the draft at any boundary is either the last
    // re-base applied by then (its result) or, before the first one, that re-base's own
    // input. A re-base stamped with its broadcast sequence is placed exactly; one that
    // was never stamped falls back to its timestamp rather than vanishing.
    const chain = new Map<ProposalId, StoredProposalRebase[]>();
    for (const rebase of this.repository.proposalRebases(roomId)) {
      const applied =
        rebase.seq !== null ? rebase.seq <= seq : Date.parse(rebase.createdAt) <= Date.parse(at);
      const rows = chain.get(rebase.proposalId) ?? [];
      rows.push({ ...rebase, seq: applied ? rebase.seq : null });
      chain.set(rebase.proposalId, rows);
    }
    return this.repository
      .proposals(roomId)
      .filter((proposal) => Date.parse(proposal.createdAt) <= Date.parse(at))
      .map((proposal) => {
        const rebases = chain.get(proposal.id) ?? [];
        const applied = rebases.filter((rebase) => rebase.seq !== null);
        const last = applied[applied.length - 1];
        if (last !== undefined) {
          return Proposal.parse({
            ...proposal,
            baseRevisionId: last.toBaseRevisionId,
            payload: last.payload,
            updatedAt: last.createdAt,
          });
        }
        const first = rebases[0];
        if (first !== undefined) {
          return Proposal.parse({
            ...proposal,
            baseRevisionId: first.fromBaseRevisionId,
            payload: first.fromPayload,
            updatedAt: proposal.createdAt,
          });
        }
        return proposal;
      });
  }

  /**
   * The owner's panel: every agent session in the room, what it may do and whether it
   * is still live. Scopes are the union of the live tokens, because a refresh can leave
   * a session holding more than one.
   */
  listAgents(session: Session, roomId: RoomId): ConnectedAgentList {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    this.requireOwner(session, room, 'list connected agents');
    const at = now();
    const agents = this.repository.agentSessions(roomId).map((stored) => {
      const live = this.repository
        .tokensForAgentSession(stored.session.id)
        .filter((token) => stored.revokedAt === null && Date.parse(token.token.expiresAt) > Date.parse(at))
        .sort((left, right) => Date.parse(right.token.issuedAt) - Date.parse(left.token.issuedAt));
      const newest = live[0] ?? null;
      const sponsor = this.repository.sponsor(stored.session.sponsorId);
      if (sponsor === null) {
        throw new Error(`agent session ${stored.session.id} names a missing sponsor`);
      }
      return ConnectedAgent.parse({
        agentSessionId: stored.session.id,
        label: stored.session.agentLabel,
        sponsor,
        startedAt: stored.session.startedAt,
        scopes: [...new Set(live.flatMap((token) => token.token.scopes))],
        issuedAt: newest === null ? null : newest.token.issuedAt,
        expiresAt: newest === null ? null : newest.token.expiresAt,
        liveTokens: live.length,
        active: live.length > 0,
      });
    });
    return ConnectedAgentList.parse({ roomId, agents });
  }

  /**
   * Revoking is the owner's act and it deletes the session's tokens, so the same bearer
   * stops authenticating: its next request is a 401, not a 403. Revoking twice is not an
   * error, it simply finds nothing left to remove.
   */
  revokeAgent(
    session: Session,
    roomId: RoomId,
    agentSessionId: AgentSessionId,
  ): RevokedAgentResponse {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    this.requireOwner(session, room, 'revoke a connected agent');
    const stored = this.repository.agentSession(agentSessionId);
    if (stored === null || stored.session.roomId !== roomId) {
      throw notFound(`agent session ${agentSessionId} is not in room ${roomId}`);
    }
    if (stored.revokedAt !== null) {
      return RevokedAgentResponse.parse({
        agentSessionId,
        revokedAt: stored.revokedAt,
        revokedTokens: 0,
      });
    }
    const revokedAt = now();
    const revokedTokens = this.repository.transaction(() =>
      this.repository.revokeAgentSession(agentSessionId, revokedAt),
    );
    // A live socket is a live credential: an open one is cut off here, because the
    // session it authenticated with no longer exists.
    this.hub.disconnect(
      roomId,
      (peer) => peer.actor.kind === 'agent' && peer.actor.agentSessionId === agentSessionId,
    );
    return RevokedAgentResponse.parse({ agentSessionId, revokedAt, revokedTokens });
  }

  // --- room provider --------------------------------------------------------

  /**
   * The room's own generation endpoint, owner-set. The key is write-only: it goes into
   * the row and comes back out only as an Authorization header on this room's own
   * outbound request, never as part of an answer.
   */
  setProvider(session: Session, roomId: RoomId, input: SetProviderBody): RoomProviderResponse {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    const human = this.requireOwner(session, room, 'set the room provider');
    const existing = this.repository.roomProvider(roomId);
    const apiKey = input.apiKey ?? existing?.apiKey ?? null;
    if (apiKey === null) {
      throw invalid(
        `room ${roomId} has no provider key yet: the first PUT must carry apiKey`,
      );
    }
    const updatedAt = now();
    this.repository.upsertRoomProvider({
      roomId,
      baseUrl: input.baseUrl,
      model: input.model,
      apiKey,
      updatedAt,
      updatedBy: human.sponsorId,
    });
    return RoomProviderResponse.parse({
      roomId,
      baseUrl: input.baseUrl,
      model: input.model,
      keySet: true,
      updatedAt,
      updatedBy: human.sponsorId,
    });
  }

  /**
   * The provider as the owner may see it. A room that never set one has no provider
   * resource, so this is a 404 and the room keeps the process default.
   */
  provider(session: Session, roomId: RoomId): RoomProviderResponse {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    this.requireOwner(session, room, 'read the room provider');
    const stored = this.repository.roomProvider(roomId);
    if (stored === null) {
      throw notFound(`room ${roomId} has no provider of its own`);
    }
    return RoomProviderResponse.parse({
      roomId,
      baseUrl: stored.baseUrl,
      model: stored.model,
      keySet: stored.apiKey.length > 0,
      updatedAt: stored.updatedAt,
      updatedBy: stored.updatedBy,
    });
  }

  // --- proposal re-base -----------------------------------------------------

  /**
   * A stale proposal is not a dead end: its author (or the card's owner) re-bases it
   * onto the current head in one call.
   *
   * The content is a three-way merge of the revision the draft was made on, the draft
   * and the head. A genuine conflict answers the sections both sides moved and writes
   * nothing at all: no revision, no accepted proposal, no re-base row. A successful
   * re-base keeps the proposal's id and author, moves its base to the head, re-runs the
   * card's pinned checks against the merged source and appends the re-base to the log,
   * so replay can still reconstruct what the draft was before.
   */
  rebaseProposal(
    session: Session,
    roomId: RoomId,
    proposalId: ProposalId,
  ): RebaseResponse | RebaseConflict {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    const proposal = this.repository.proposal(proposalId);
    if (proposal === null || proposal.roomId !== roomId) {
      throw notFound(`proposal ${proposalId} is not in room ${roomId}`);
    }
    const card = this.requireCard(roomId, proposal.objectId);
    const sponsorId = session.actor.sponsorId;
    if (sponsorId !== proposal.author.sponsorId && sponsorId !== card.ownerSponsorId) {
      throw forbidden(
        `only the proposal's author ${proposal.author.sponsorId} or the card's owner ${card.ownerSponsorId} can re-base ${proposalId}`,
      );
    }
    if (proposal.status !== 'open') {
      throw conflict(`proposal ${proposalId} is already ${proposal.status}`);
    }
    const head = this.repository.headRevision(proposal.objectId);
    if (head === null) throw invalid(`card ${proposal.objectId} has no revisions`);
    if (proposal.baseRevisionId === head.revisionId) {
      throw conflict(
        `proposal ${proposalId} is already based on the head revision ${head.revisionId}; there is nothing to re-base`,
      );
    }
    const base = this.repository.revision(proposal.baseRevisionId);
    if (base === null || base.objectId !== proposal.objectId) {
      throw invalid(
        `proposal ${proposalId} names base revision ${proposal.baseRevisionId}, which is not a revision of ${proposal.objectId}`,
      );
    }
    const merged = mergeCardContent({
      objectId: proposal.objectId,
      baseRevisionId: base.revisionId,
      headRevisionId: head.revisionId,
      base: base.payload,
      proposal: proposal.payload,
      head: head.payload,
    });
    if ('conflict' in merged) return merged.conflict;

    const payload = SharedRevisionPayload.parse(merged.merged);
    const rebasedAt = now();
    // A re-base is recorded with the run that measured it; a card with no check bar
    // (a brief or a tasks card) has nothing to run, so it records the re-base alone.
    const run = this.runRebaseChecks(roomId, card, head, payload, rebasedAt);
    const rebaseId = newRebaseId();
    const updated = this.repository.transaction(() => {
      this.repository.insertProposalRebase({
        id: rebaseId,
        roomId,
        proposalId,
        objectId: proposal.objectId,
        fromBaseRevisionId: base.revisionId,
        fromPayload: proposal.payload,
        toBaseRevisionId: head.revisionId,
        payload,
        runId: run === null ? null : run.id,
        seq: null,
        createdAt: rebasedAt,
      });
      return this.repository.updateProposalRebase(
        proposalId,
        head.revisionId,
        payload,
        rebasedAt,
      );
    });
    // The broadcast assigns the sequence, and the re-base is stamped with it, so replay
    // is exact about which side of a boundary the draft's rewrite falls on.
    const publishedSeq = this.publishSnapshot(roomId);
    this.repository.markProposalRebaseSeq(rebaseId, publishedSeq);
    return RebaseResponse.parse({
      status: 'rebased',
      proposal: updated,
      previousBaseRevisionId: base.revisionId,
      baseRevisionId: head.revisionId,
      headRevisionId: head.revisionId,
      diff: diffCardContent(head.payload, payload),
      run,
    });
  }

  /**
   * The checks a re-base re-runs: the card's pinned suite when a loop exists, else one
   * built from the card's current check bar. Only a prototype has a check bar, so a
   * brief or a tasks re-base has nothing to measure and records no run. The run names
   * the head revision it was measured against, because the merged source is a draft and
   * not a revision of the card.
   */
  private runRebaseChecks(
    roomId: RoomId,
    card: Card,
    head: Revision,
    payload: SharedRevisionPayload,
    at: IsoDateTime,
  ): CheckRun | null {
    if (payload.type !== 'prototype') return null;
    const suite =
      this.repository.latestSuiteForObject(card.id) ??
      (() => {
        const created = CheckSuite.parse({
          id: newSuiteId(),
          roomId,
          objectId: card.id,
          name: `${payload.title} check bar`,
          checks: payload.checkBar,
          createdAt: at,
        });
        this.repository.insertCheckSuite(created);
        return created;
      })();
    const startedAtMs = performance.now();
    const outcomes = staticCheckEvaluator.evaluate(payload.source, suite.checks);
    const durationMs = Math.max(0, Math.round(performance.now() - startedAtMs));
    const results: CheckResult[] = outcomes.map((outcome) => ({
      checkId: outcome.checkId,
      status: outcome.status,
      exitCode: outcome.status === 'passed' ? 0 : outcome.status === 'failed' ? 1 : null,
      detail: outcome.detail.slice(0, 1000),
      durationMs,
    }));
    const failed = outcomes.filter((outcome) => outcome.status === 'failed').length;
    const run = CheckRun.parse({
      id: newRunId(),
      suiteId: suite.id,
      roomId,
      objectId: card.id,
      revisionId: head.revisionId,
      status: failed === 0 ? 'passed' : 'failed',
      results,
      startedAt: at,
      finishedAt: at,
    });
    this.repository.insertCheckRun(run);
    this.hub.publish(roomId, (seq) => ({ type: 'server.checkRunRecorded', seq, run }));
    return run;
  }

  /**
   * One stored shot of a revision. Reading a shot is reading the room, so it is gated on
   * the same capability; a revision that was never measured in a browser has no shot,
   * and that is a named 404 rather than an empty image.
   */
  screenshot(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    revisionId: RevisionId,
    viewport: string,
  ): StoredScreenshot {
    const card = this.requireCard(roomId, objectId);
    this.permit(session, 'room.read', roomId, card.ownerSponsorId);
    const revision = this.repository.revision(revisionId);
    if (revision === null || revision.objectId !== objectId) {
      throw notFound(`revision ${revisionId} is not a revision of card ${objectId}`);
    }
    const shot = this.repository.screenshot(roomId, objectId, revisionId, viewport);
    if (shot === null) {
      throw notFound(
        `no ${viewport} screenshot was recorded for revision ${revisionId}; the browser evaluator records one per measured revision`,
      );
    }
    return shot;
  }

  // --- compile --------------------------------------------------------------

  /**
   * Compiles one prototype revision's TSX into a runnable ES module. Reading content is
   * a read: any member may compile what any member can see, and the vendored runtime is
   * the only thing the result is allowed to import.
   */
  async compilePrototype(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    input: CompilePrototypeBody,
  ): Promise<CompiledPrototype | CompileFailure> {
    const card = this.requireCard(roomId, objectId);
    this.permit(session, 'room.read', roomId, card.ownerSponsorId);
    if (card.type !== 'prototype') {
      throw invalid(`a compile needs a prototype; ${card.id} is a ${card.type} card`);
    }
    const revision =
      input.revisionId === undefined
        ? this.repository.headRevision(objectId)
        : this.repository.revision(input.revisionId);
    if (revision === null) throw notFound(`card ${objectId} has no revision to compile`);
    if (revision.objectId !== objectId) {
      throw invalid(`revision ${revision.revisionId} does not belong to ${objectId}`);
    }
    if (revision.payload.type !== 'prototype') {
      throw invalid(`revision ${revision.revisionId} carries no prototype source`);
    }
    // The TSX lives in the source's script field: that is the prototype's module, and
    // the markup and stylesheet stay what they were.
    const emptySource: readonly CompileDiagnostic[] = [
      {
        text: 'the prototype has no TSX source to compile',
        line: null,
        column: null,
        lineText: null,
      },
    ];
    const outcome =
      revision.payload.source.js.trim().length === 0
        ? { ok: false as const, diagnostics: emptySource }
        : await compileTsx(revision.payload.source.js, process.cwd());
    if (!outcome.ok) {
      return CompileFailure.parse({
        status: 'failed',
        objectId,
        revisionId: revision.revisionId,
        message: `this prototype does not compile: ${outcome.diagnostics[0]?.text ?? 'unknown error'}`.slice(0, 500),
        diagnostics: outcome.diagnostics,
      });
    }
    if (outcome.module.trim().length === 0) {
      return CompileFailure.parse({
        status: 'failed',
        objectId,
        revisionId: revision.revisionId,
        message: 'this prototype does not compile: the prototype source compiled to an empty module',
        diagnostics: [
          {
            text: 'the prototype source compiled to an empty module',
            line: null,
            column: null,
            lineText: null,
          },
        ],
      });
    }
    return CompiledPrototype.parse({
      status: 'compiled',
      objectId,
      revisionId: revision.revisionId,
      module: outcome.module,
      imports: outcome.imports,
      importMap: outcome.importMap,
    });
  }

  // --- live state -----------------------------------------------------------

  /**
   * The live state a prototype's controls write. Members write it; the observer role
   * is refused by the same role table that guards every other write, and the bounds
   * are checked before anything is persisted so a refusal writes nothing.
   *
   * Last write wins per key, keys are namespaced by the card that owns them, and the
   * whole room is bounded: an unbounded live state is a denial of service on every
   * other member's socket.
   */
  applyState(session: Session, roomId: RoomId, input: StatePatch): RoomStateResponse {
    const room = this.requireRoom(roomId);
    this.requireCard(roomId, input.cardId);
    this.permit(session, 'state.write', roomId, room.ownerSponsorId);
    const names = Object.keys(input.patch);
    if (names.length === 0) {
      throw invalid('a state patch must set or remove at least one key');
    }
    if (names.length > STATE_LIMITS.patchKeys) {
      throw stateLimit(
        `a state patch may touch at most ${STATE_LIMITS.patchKeys} keys; this one touches ${names.length}`,
      );
    }
    let added = 0;
    for (const [name, value] of Object.entries(input.patch)) {
      if (value === null) continue;
      const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
      if (bytes > STATE_LIMITS.valueBytes) {
        throw stateLimit(
          `state value "${name}" is ${bytes} bytes; one value may be at most ${STATE_LIMITS.valueBytes}`,
        );
      }
      added += bytes;
    }
    const ceiling = STATE_LIMITS.roomBytes;
    // Removed keys free their bytes, so the patch is measured as the room would be
    // after it, not as it is now.
    let freed = 0;
    const existing = new Map(this.repository.stateEntries(roomId).map((entry) => [entry.key, entry]));
    for (const name of names) {
      const entry = existing.get(`${input.cardId}/${name}`);
      if (entry === undefined) continue;
      const bytes = Buffer.byteLength(JSON.stringify(entry.value), 'utf8');
      if (input.patch[name] === null) freed += bytes;
      else added -= bytes;
    }
    const after = this.repository.stateBytes(roomId) - freed + added;
    if (after > ceiling) {
      throw stateLimit(
        `room ${roomId} would hold ${after} bytes of live state; the ceiling is ${ceiling}`,
      );
    }
    this.repository.applyStatePatch({
      roomId,
      cardId: input.cardId,
      patch: input.patch,
      actor: session.actor,
      at: now(),
    });
    // A live state write has no dedicated event type yet (the canvas reducer is the
    // other lane's file), so the change is published as an authoritative snapshot that
    // carries the new `stateSeq` and the whole state.
    this.publishSnapshot(roomId);
    return RoomStateResponse.parse({
      roomId,
      state: this.buildState(roomId),
    });
  }

  /** The live state as the room holds it, for a client that wants it without a snapshot. */
  state(session: Session, roomId: RoomId): RoomStateResponse {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    // Live state is the contributors' shared scratch space, so it is read by the same
    // roles that may write it: a read-only observer is refused here as it is on a
    // write, and a share token never reaches this line (its own rule refuses room.read).
    this.requireStateContributor(session, roomId);
    return RoomStateResponse.parse({ roomId: room.id, state: this.buildState(roomId) });
  }

  /** The role half of the state gate, shared by reading it and writing it. */
  private requireStateContributor(session: Session, roomId: RoomId): void {
    const membership = this.requireMembership(roomId, session.actor.sponsorId);
    requireRoleAllows(session, 'state.write', membership.role);
  }

  private buildState(roomId: RoomId): RoomState {
    const entries: Record<string, StateEntry> = {};
    for (const entry of this.repository.stateEntries(roomId)) entries[entry.key] = entry;
    return RoomState.parse({ stateSeq: this.repository.stateSeq(roomId), entries });
  }

  // --- replay ---------------------------------------------------------------

  /**
   * The room as of sequence `seq`, for a scrubber.
   *
   * Card existence and content are exact: the event log says which objects existed by
   * that sequence and how many revisions had landed on each, so the head revision at
   * `seq` is the object's revision with that chain position. The room's audit
   * collections are immutable rows, so they are scoped to the moment the boundary event
   * happened. Placement is the card's current placement: the log records that a card
   * moved, not where it was, so a historical position would have to be invented.
   */
  replay(session: Session, roomId: RoomId, seq: number): RoomSnapshot {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    const head = this.repository.seq(roomId);
    if (seq > head) {
      throw invalid(`replay seq ${seq} is beyond the room head ${head}`);
    }
    const at = this.repository.roomEventAt(roomId, seq) ?? room.createdAt;
    const events = this.repository.roomEventsUpTo(roomId, seq);
    const existed = new Set<ObjectId>();
    const landings = new Map<ObjectId, number>();
    for (const event of events) {
      if (event.objectId === null) continue;
      existed.add(event.objectId);
      if (event.type === 'server.revisionLanded') {
        landings.set(event.objectId, (landings.get(event.objectId) ?? 0) + 1);
      }
    }

    const allRevisions = this.repository.revisions(roomId);
    const revisions = allRevisions.filter((revision) => {
      const landed = landings.get(revision.objectId) ?? 0;
      return revision.seq <= landed;
    });
    const heads = new Map<ObjectId, Revision>();
    for (const revision of revisions) heads.set(revision.objectId, revision);

    const createdBy = (value: string): boolean => Date.parse(value) <= Date.parse(at);
    const cards = this.repository
      .cards(roomId)
      .filter((card) => existed.has(card.id))
      .map((card) => {
        const headRevision = heads.get(card.id);
        if (headRevision === undefined) return card;
        // Content is the revision that was head then; placement and `updatedAt` are the
        // live row's, because the log records that a card moved without recording where.
        return assembleCard(
          headRevision.payload,
          {
            id: card.id,
            roomId: card.roomId,
            ownerSponsorId: card.ownerSponsorId,
            x: card.x,
            y: card.y,
            width: card.width,
            height: card.height,
            zIndex: card.zIndex,
            createdAt: card.createdAt,
            updatedAt: card.updatedAt,
          },
          card.type === 'prototype' ? card.lastCheckRunId : null,
        );
      });
    const memberships = this.repository
      .sponsorsForRoom(room.id)
      .filter((sponsor) => {
        const membership = this.repository.membership(room.id, sponsor.id);
        return membership !== null && createdBy(membership.joinedAt);
      });
    const edges = this.repository.edges(roomId).filter((edge) => createdBy(edge.createdAt));
    return RoomSnapshot.parse({
      roomId,
      seq,
      room: Room.parse({ ...room, memberSponsorIds: memberships.map((sponsor) => sponsor.id) }),
      sponsors: memberships,
      cards,
      revisions,
      proposals: this.replayProposals(roomId, seq, at),
      comments: this.repository.comments(roomId).filter((row) => createdBy(row.createdAt)),
      edges,
      stale: evaluateStaleness(
        edges,
        new Map([...heads].map(([objectId, revision]) => [objectId, revision.revisionId])),
        at,
      ),
      decisions: this.repository.decisions(roomId).filter((row) => createdBy(row.createdAt)),
      loops: this.repository.loops(roomId).filter((row) => createdBy(row.createdAt)),
      variants: this.repository.variants(roomId).filter((row) => createdBy(row.createdAt)),
      trials: this.repository.trials(roomId).filter((row) => createdBy(row.measuredAt)),
      // Live state is last-write-wins and carries its own counter, so a replay shows the
      // state as it is now: the per-key history lives in the audit rows, not here.
      state: this.buildState(roomId),
    });
  }

  // --- reads ----------------------------------------------------------------

  snapshot(session: Session, roomId: RoomId): RoomSnapshot {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    return this.buildSnapshot(room);
  }

  history(session: Session, roomId: RoomId): RoomHistoryResponse {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    return {
      roomId,
      revisions: this.repository.revisions(roomId),
      decisions: this.repository.decisions(roomId),
      edges: this.repository.edges(roomId),
      reviews: this.repository.reviews(roomId),
      branches: this.repository.branches(roomId),
      loops: this.repository.loops(roomId),
      variants: this.repository.variants(roomId),
      trials: this.repository.trials(roomId),
      checkRuns: this.repository.checkRuns(roomId),
    };
  }

  currentSeq(roomId: RoomId): RoomSeq {
    return this.repository.seq(roomId);
  }

  /**
   * One card's own chain, in `seq` order. The chain is validated before it is
   * returned, so a gap or a repeat is a server fault rather than a history a UI would
   * happily list as restorable points.
   */
  cardHistory(session: Session, roomId: RoomId, objectId: ObjectId): CardHistoryResponse {
    const card = this.requireCard(roomId, objectId);
    this.permit(session, 'room.read', roomId, card.ownerSponsorId);
    const revisions = this.repository.revisionsForObject(objectId);
    const chain = validateRevisionChain(revisions);
    if (!chain.ok) {
      throw new Error(
        `card ${objectId} does not have a contiguous revision chain: ${JSON.stringify(chain.errors)}`,
      );
    }
    return CardHistoryResponse.parse({
      objectId,
      headRevisionId: chain.head === null ? null : chain.head.revisionId,
      revisions,
    });
  }

  /**
   * Compare, computed once on the server. Two revisions of one card, or one proposal
   * against the revision it was drafted on; either way the typed diff is derived here,
   * so every client renders the same entries instead of re-deriving them.
   */
  compare(
    session: Session,
    roomId: RoomId,
    query: CompareQuery,
  ): RevisionComparison | ProposalComparison {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);

    if ('proposalId' in query) {
      const proposal = this.repository.proposal(query.proposalId);
      if (proposal === null || proposal.roomId !== roomId) {
        throw notFound(`proposal ${query.proposalId} is not in room ${roomId}`);
      }
      this.requireCard(roomId, proposal.objectId);
      const baseRevision = this.repository.revision(proposal.baseRevisionId);
      // A proposal whose base no longer resolves has nothing to be compared against:
      // its diff would be against a revision the room cannot show.
      if (baseRevision === null || baseRevision.objectId !== proposal.objectId) {
        throw notFound(
          `proposal ${proposal.id} names base revision ${proposal.baseRevisionId}, which no longer resolves on card ${proposal.objectId}`,
        );
      }
      return ProposalComparison.parse({
        objectId: proposal.objectId,
        baseRevision,
        proposal,
        diff: diffCardContent(baseRevision.payload, proposal.payload),
      });
    }

    this.requireCard(roomId, query.objectId);
    const left = this.requireComparableRevision(query.objectId, query.leftRevisionId);
    const right = this.requireComparableRevision(query.objectId, query.rightRevisionId);
    return RevisionComparison.parse({
      objectId: query.objectId,
      left,
      right,
      diff: diffCardContent(left.payload, right.payload),
    });
  }

  /**
   * Restore by appending. The named old revision is never rewritten: its payload comes
   * back as a new head whose parent is the current head, so the chain stays contiguous
   * and every landed revision keeps its identity.
   */
  restoreRevision(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    input: RestoreRevisionBody,
  ): RestoreResponse {
    const card = this.requireCard(roomId, objectId);
    // `revision.restore` is human-only inside checkCapability, so an agent is refused
    // here whatever scopes its token carries.
    this.permit(session, 'revision.restore', roomId, card.ownerSponsorId);
    const target = this.repository.revision(input.revisionId);
    if (target === null || target.objectId !== objectId) {
      throw notFound(`revision ${input.revisionId} is not a revision of card ${objectId}`);
    }
    const head = this.repository.headRevision(objectId);
    if (head === null) throw invalid(`card ${objectId} has no revisions`);
    if (input.baseRevisionId !== head.revisionId) {
      throw staleBaseConflict({
        objectId,
        baseRevisionId: input.baseRevisionId,
        currentRevisionId: head.revisionId,
      });
    }
    const decidedBy = requireHuman(session, 'restoring a revision');
    const createdAt = now();
    const decision = Decision.parse({
      id: newDecisionId(),
      objectId,
      revisionId: target.revisionId,
      baseRevisionId: input.baseRevisionId,
      kind: 'restore',
      decidedBy,
      rationale: `Restored revision ${target.revisionId} (seq ${target.seq}) as a new head`,
      createdAt,
    });
    const revision = Revision.parse({
      revisionId: newRevisionId(),
      objectId,
      parentRevisionId: head.revisionId,
      seq: head.seq + 1,
      author: decidedBy,
      payload: target.payload,
      createdAt,
    });
    this.repository.transaction(() => {
      this.repository.insertDecision(decision, roomId);
      this.repository.insertRevision(revision, roomId);
      this.repository.updateCardContent(objectId, target.payload, createdAt);
    });
    this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision }));
    this.hub.publish(roomId, (seq) => ({
      type: 'server.cardDelta',
      seq,
      delta: { op: 'upsert', card: this.requireCard(roomId, objectId) },
    }));
    this.publishStaleness(roomId, objectId);
    this.publishSnapshot(roomId);
    return RestoreResponse.parse({
      decision,
      revision,
      card: this.requireCard(roomId, objectId),
    });
  }

  // --- cards ----------------------------------------------------------------

  createCard(session: Session, roomId: RoomId, input: CreateCardBody): Card {
    this.permit(session, 'object.write', roomId, session.actor.sponsorId);
    const createdAt = now();
    const card = assembleCard(
      input.content,
      {
        id: newObjectId(),
        roomId,
        ownerSponsorId: session.actor.sponsorId,
        x: input.x,
        y: input.y,
        width: input.width,
        height: input.height,
        zIndex: input.zIndex,
        createdAt,
        updatedAt: createdAt,
      },
      null,
    );
    // A card is born with revision 1, so its content is revisioned from the start.
    const revision = Revision.parse({
      revisionId: newRevisionId(),
      objectId: card.id,
      parentRevisionId: null,
      seq: 1,
      author: session.actor,
      payload: input.content,
      createdAt,
    });
    this.repository.transaction(() => {
      this.repository.insertCard(card);
      this.repository.insertRevision(revision, roomId);
    });
    this.hub.publish(roomId, (seq) => ({
      type: 'server.cardDelta',
      seq,
      delta: { op: 'upsert', card },
    }));
    this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision }));
    return card;
  }

  /** Live placement only; content changes are revisions. Owning sponsor only. */
  updateCard(session: Session, roomId: RoomId, objectId: ObjectId, patch: UpdateCardBody): Card {
    const card = this.requireCard(roomId, objectId);
    this.permit(session, 'object.write', roomId, card.ownerSponsorId);
    const placement: CardPlacement = {
      x: patch.x ?? card.x,
      y: patch.y ?? card.y,
      width: patch.width ?? card.width,
      height: patch.height ?? card.height,
      zIndex: patch.zIndex ?? card.zIndex,
    };
    const updated = this.repository.updateCardPlacement(objectId, placement, now());
    if (patch.width === undefined && patch.height === undefined) {
      this.hub.publish(roomId, (seq) => ({
        type: 'server.cardDelta',
        seq,
        delta: { op: 'move', objectId, x: updated.x, y: updated.y, zIndex: updated.zIndex },
      }));
    } else {
      this.hub.publish(roomId, (seq) => ({
        type: 'server.cardDelta',
        seq,
        delta: { op: 'upsert', card: updated },
      }));
    }
    return updated;
  }

  // --- revisions ------------------------------------------------------------

  landRevision(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    input: LandRevisionBody,
  ): Revision {
    const card = this.requireCard(roomId, objectId);
    // Landing a revision replaces the card's live content, which is the owner's act:
    // `object.write` is owner-only, so a member contributes by proposing and the owner
    // lands, instead of a second path that promotes without a decision.
    this.permit(session, 'object.write', roomId, card.ownerSponsorId);
    if (input.payload.type !== card.type) {
      throw invalid(`payload type ${input.payload.type} does not match card type ${card.type}`);
    }
    const head = this.repository.headRevision(objectId);
    if (input.baseRevisionId !== undefined && head !== null && head.revisionId !== input.baseRevisionId) {
      throw staleBaseConflict({
        objectId,
        baseRevisionId: input.baseRevisionId,
        currentRevisionId: head.revisionId,
      });
    }
    const createdAt = now();
    const revision = Revision.parse({
      revisionId: newRevisionId(),
      objectId,
      parentRevisionId: head === null ? null : head.revisionId,
      seq: head === null ? 1 : head.seq + 1,
      author: session.actor,
      payload: input.payload,
      createdAt,
    });
    this.repository.transaction(() => {
      this.repository.insertRevision(revision, roomId);
      this.repository.updateCardContent(objectId, input.payload, createdAt);
    });
    const updated = this.requireCard(roomId, objectId);
    this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision }));
    this.hub.publish(roomId, (seq) => ({
      type: 'server.cardDelta',
      seq,
      delta: { op: 'upsert', card: updated },
    }));
    this.publishStaleness(roomId, objectId);
    return revision;
  }

  // --- import ---------------------------------------------------------------

  /**
   * Drop something a team already has (a PRD, a page, a note) into a room and get the
   * two cards the product is about: a brief holding the source, and a prototype
   * drafted from it with a `drives` edge between them.
   *
   * The order is deliberate. Everything that can fail happens before the first write:
   * the URL is fetched and screened, the source is de-duplicated, and the draft is
   * generated. Then one transaction writes the pair, so a room never shows a brief
   * whose prototype was half written, and a generator failure still lands the brief
   * with a named reason instead of nothing.
   */
  async importSource(
    session: Session,
    roomId: RoomId,
    input: ImportSourceBody,
  ): Promise<ImportResponse> {
    // `revision.propose` is what a contributor carries and an observer does not, so
    // the role gate refuses an observer here without a second rule.
    this.permit(session, 'revision.propose', roomId, session.actor.sponsorId);

    const { text, source } = await this.resolveImport(input);
    const existing = this.repository
      .revisions(roomId)
      .find((revision) => revision.source?.ref === source.ref);
    if (existing !== undefined) {
      throw alreadyImported(
        `${source.ref} was already imported into this room as card ${existing.objectId} (revision ${existing.revisionId})`,
      );
    }

    const createdAt = now();
    const brief = briefContentFrom(text, source);
    const x = input.x ?? 80;
    const y = input.y ?? 80;
    const briefCard = assembleCard(
      brief,
      {
        id: newObjectId(),
        roomId,
        ownerSponsorId: session.actor.sponsorId,
        x,
        y,
        width: 420,
        height: 320,
        zIndex: 0,
        createdAt,
        updatedAt: createdAt,
      },
      null,
    ) as BriefCard;
    const briefRevision = Revision.parse({
      revisionId: newRevisionId(),
      objectId: briefCard.id,
      parentRevisionId: null,
      seq: 1,
      author: session.actor,
      payload: brief,
      source,
      createdAt,
    });

    const draft = await this.draftPrototype(session, roomId, brief, briefCard.id, source, {
      x: x + 500,
      y,
      createdAt,
    });

    this.repository.transaction(() => {
      this.repository.insertCard(briefCard);
      this.repository.insertRevision(briefRevision, roomId);
      if (draft.ok) {
        this.repository.insertCard(draft.card);
        this.repository.insertRevision(draft.revision, roomId);
        this.repository.insertEdge(draft.edge);
      }
    });

    this.hub.publish(roomId, (seq) => ({
      type: 'server.cardDelta',
      seq,
      delta: { op: 'upsert', card: briefCard },
    }));
    this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision: briefRevision }));
    if (draft.ok) {
      const card = draft.card;
      const revision = draft.revision;
      this.hub.publish(roomId, (seq) => ({
        type: 'server.cardDelta',
        seq,
        delta: { op: 'upsert', card },
      }));
      this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision }));
    }

    return ImportResponse.parse({
      status: 'imported',
      source,
      brief: briefCard,
      prototype: draft.ok ? draft.card : null,
      edge: draft.ok ? draft.edge : null,
      generation: draft.ok
        ? { status: 'generated', label: draft.label, rationale: draft.rationale }
        : { status: 'unavailable', reason: draft.reason },
      note: this.importNote(input, source, text),
    });
  }

  /** The text and its provenance, or a named refusal. Never a partial result. */
  private async resolveImport(
    input: ImportSourceBody,
  ): Promise<{ readonly text: string; readonly source: RevisionSource }> {
    if (input.kind === 'url') {
      const fetched = await fetchImportSource(input.url);
      return {
        text: fetched.text,
        source: RevisionSource.parse({
          kind: 'import-url',
          ref: fetched.url,
          fetchedAt: fetched.fetchedAt,
        }),
      };
    }
    const text = input.text.trim();
    if (text.length === 0) throw importLimit('that import is empty: paste some text');
    if (text.length > MAX_TEXT_CHARS) {
      throw importLimit(
        `that import is ${text.length} characters, over the ${MAX_TEXT_CHARS} character import limit`,
      );
    }
    return {
      text,
      source: RevisionSource.parse({
        // A screenshot note is text: the server reads no images, and the response says so.
        kind: input.kind === 'note' ? 'import-note' : 'import-markdown',
        ref: `sha256:${createHash('sha256').update(text).digest('hex')}`,
        fetchedAt: null,
      }),
    };
  }

  /**
   * The provider's draft, through the room's own generator. A failure is not an
   * exception here: it is a named reason the response carries, because the brief is
   * still worth keeping and the user can retry the prototype on its own.
   */
  private async draftPrototype(
    session: Session,
    roomId: RoomId,
    brief: BriefContent,
    briefObjectId: ObjectId,
    source: RevisionSource,
    placement: { readonly x: number; readonly y: number; readonly createdAt: IsoDateTime },
  ): Promise<
    | {
        readonly ok: true;
        readonly card: PrototypeCard;
        readonly revision: Revision;
        readonly edge: CausalEdge;
        readonly label: string;
        readonly rationale: string;
      }
    | { readonly ok: false; readonly reason: string }
  > {
    const seed = seedSourceFrom(brief, source);
    const content = PrototypeContent.parse({
      type: 'prototype',
      title: brief.title,
      source: seed,
      viewport: 'desktop',
      checkBar: importedCheckBar(),
    });
    const cardId = newObjectId();
    const placementFor = (updatedAt: IsoDateTime): CardPlacementInput => ({
      id: cardId,
      roomId,
      ownerSponsorId: session.actor.sponsorId,
      x: placement.x,
      y: placement.y,
      width: 560,
      height: 420,
      zIndex: 0,
      createdAt: placement.createdAt,
      updatedAt,
    });
    const card = assembleCard(content, placementFor(placement.createdAt), null) as PrototypeCard;
    const suite = CheckSuite.parse({
      id: newSuiteId(),
      roomId,
      objectId: cardId,
      name: 'import',
      checks: content.checkBar,
      createdAt: placement.createdAt,
    });
    let proposed: ProposedVariant | null = null;
    try {
      const variants = await this.generatorFor(roomId).generate({
        card,
        baseRevision: { revisionId: newRevisionId(), source: seed },
        suite,
        count: 1,
        direction: {
          label: 'draft from the imported brief',
          rationale: `${brief.title}\n\n${brief.bodyMarkdown.slice(0, 1_200)}`,
        },
      });
      proposed = variants[0] ?? null;
    } catch (error) {
      // The reason is the seam's own message, which never carries a key, a header or
      // the prompt; anything else is named by its error type.
      const reason =
        error instanceof VariantGenerationError
          ? error.message
          : `the generator failed (${error instanceof Error ? error.name : 'unknown error'})`;
      return { ok: false, reason };
    }
    if (proposed === null) {
      return { ok: false, reason: 'the generator proposed no candidate for this brief' };
    }
    const updatedAt = now();
    const drafted = PrototypeContent.parse({ ...content, source: proposed.source });
    return {
      ok: true,
      card: assembleCard(drafted, placementFor(updatedAt), null) as PrototypeCard,
      revision: Revision.parse({
        revisionId: newRevisionId(),
        objectId: cardId,
        parentRevisionId: null,
        seq: 1,
        author: session.actor,
        payload: drafted,
        // The prototype names the brief it was drafted from, so a reader can follow
        // an import back to its source without guessing.
        source: { kind: 'generated', ref: briefObjectId, fetchedAt: null },
        createdAt: updatedAt,
      }),
      edge: CausalEdge.parse({
        id: newEdgeId(),
        roomId,
        relation: 'drives',
        from: { kind: 'object', objectId: briefObjectId },
        to: { kind: 'object', objectId: cardId },
        rationale: 'the prototype was drafted from this brief when it was imported',
        createdAt: updatedAt,
      }),
      label: proposed.direction.label,
      rationale: proposed.direction.rationale,
    };
  }

  /** What the client should tell the user about the kind it imported. */
  private importNote(input: ImportSourceBody, source: RevisionSource, text: string): string {
    if (input.kind === 'note') {
      return 'a screenshot note is imported as text: no image is read, so the visual itself is not imported';
    }
    if (input.kind === 'url') {
      const host = new URL(source.ref).host;
      return `fetched ${text.length} characters of text from ${host}`;
    }
    return `imported ${text.length} characters of pasted text as the brief`;
  }

  // --- causal edges ---------------------------------------------------------

  createEdge(session: Session, roomId: RoomId, input: CreateEdgeBody): CausalEdge {
    this.permit(session, 'revision.propose', roomId, session.actor.sponsorId);
    const edge = CausalEdge.parse({
      id: newEdgeId(),
      roomId,
      relation: input.relation,
      from: input.from,
      to: input.to,
      ...(input.rationale === undefined ? {} : { rationale: input.rationale }),
      createdAt: now(),
    });
    this.requireCard(roomId, edge.from.objectId);
    this.requireCard(roomId, edge.to.objectId);
    this.repository.insertEdge(edge);
    this.publishSnapshot(roomId);
    return edge;
  }

  // --- proposals ------------------------------------------------------------

  createProposal(session: Session, roomId: RoomId, input: CreateProposalBody): Proposal {
    const draft = input.draft;
    const card = this.requireCard(roomId, draft.objectId);
    this.permit(session, 'revision.propose', roomId, card.ownerSponsorId);
    if (draft.payload.type !== card.type) {
      throw invalid(`payload type ${draft.payload.type} does not match card type ${card.type}`);
    }
    const base = this.repository.revision(draft.baseRevisionId);
    if (base === null || base.objectId !== draft.objectId) {
      throw invalid(`base revision ${draft.baseRevisionId} does not belong to ${draft.objectId}`);
    }
    this.validateOrigin(roomId, draft.objectId, input.origin);
    return this.persistProposal(session, roomId, {
      objectId: draft.objectId,
      baseRevisionId: draft.baseRevisionId,
      payload: draft.payload,
      origin: input.origin,
    });
  }

  /**
   * Forward ripple. The caller names the upstream revision that moved; the server
   * finds every dependent card whose `drives`/`revises` edge is stale against it,
   * drafts a real change to that dependent's own content through the generation seam,
   * and persists one proposal per edge pinned to the edge and to that revision.
   *
   * Idempotent per (edge, sourceRevisionId): a repeat answers with the proposals that
   * already exist and writes no second row, and the draft is never regenerated for a
   * proposal that is already there.
   */
  async forwardRipple(
    session: Session,
    roomId: RoomId,
    input: ForwardRippleBody,
  ): Promise<RippleResponse> {
    const source = this.requireCard(roomId, input.sourceObjectId);
    this.permit(session, 'revision.propose', roomId, source.ownerSponsorId);
    const head = this.repository.headRevision(source.id);
    if (head === null) throw invalid(`card ${source.id} has no revisions`);
    const named = this.repository.revision(input.sourceRevisionId);
    if (named === null || named.objectId !== source.id) {
      throw invalid(`revision ${input.sourceRevisionId} does not belong to ${source.id}`);
    }
    if (head.revisionId !== named.revisionId) {
      // Only the head carries the intent a dependent card should reconcile with; an
      // older revision was already superseded by a later one.
      throw staleBaseConflict({
        objectId: source.id,
        baseRevisionId: named.revisionId,
        currentRevisionId: head.revisionId,
      });
    }

    const edges = this.repository.edges(roomId);
    const downstream = edges.filter(
      (edge) =>
        edge.from.kind === 'revision' &&
        edge.from.objectId === source.id &&
        edge.to.objectId !== source.id &&
        (edge.relation === 'drives' || edge.relation === 'revises'),
    );
    if (downstream.length === 0) {
      throw invalid(
        `card ${source.id} has no downstream drives or revises edge, so nothing can ripple forward`,
      );
    }
    // Stale *against this revision*: `staleSinceRevisionId` is the source card's
    // current head, so a record naming any other head belongs to a later ripple.
    const stale = evaluateStaleness(edges, this.repository.headsForRoom(roomId), now()).filter(
      (record) =>
        record.sourceObjectId === source.id &&
        record.staleSinceRevisionId === named.revisionId,
    );
    if (stale.length === 0) {
      throw conflict(
        `no dependent card is stale against revision ${named.revisionId}; nothing to ripple forward`,
      );
    }

    const existing = this.repository.proposals(roomId);
    const proposals: Proposal[] = [];
    const createdProposalIds: ProposalId[] = [];
    for (const record of stale) {
      const already = existing.find(
        (proposal) =>
          proposal.origin.kind === 'forward-ripple' &&
          proposal.origin.edgeId === record.edgeId &&
          proposal.origin.sourceRevisionId === record.staleSinceRevisionId,
      );
      if (already !== undefined) {
        proposals.push(already);
        continue;
      }
      const dependent = this.requireCard(roomId, record.objectId);
      const dependentHead = this.repository.headRevision(dependent.id);
      if (dependentHead === null) throw invalid(`card ${dependent.id} has no revisions`);
      const payload = await this.draftRipple({
        dependent,
        dependentHead,
        source,
        sourceRevision: named,
      });
      const proposal = this.persistProposal(session, roomId, {
        objectId: dependent.id,
        // The proposal is a change against the dependent's current head, which is the
        // revision a decision on it will name.
        baseRevisionId: dependentHead.revisionId,
        payload,
        origin: forwardRippleOrigin(record),
      });
      proposals.push(proposal);
      createdProposalIds.push(proposal.id);
    }
    return RippleResponse.parse({ proposals, createdProposalIds });
  }

  /**
   * Reverse ripple from a pin comment. The comment names the prototype and the
   * revision it was pinned on; the server walks the causal edges that point at that
   * prototype and proposes the comment's insight back to *every* upstream brief and
   * tasks card it reaches, pinned to each target's head revision.
   *
   * Idempotent per comment: a comment promotes at most once, and a repeat answers with
   * the proposals it already became.
   */
  async reverseRipple(
    session: Session,
    roomId: RoomId,
    input: ReverseRippleBody,
  ): Promise<RippleResponse> {
    const comment = this.repository.comment(input.commentId);
    if (comment === null || comment.roomId !== roomId) {
      throw notFound(`comment ${input.commentId} is not in room ${roomId}`);
    }
    const anchoredObjectId = comment.anchor.objectId;
    if (anchoredObjectId === null) {
      throw invalid(`comment ${comment.id} is not anchored to a card in room ${roomId}`);
    }
    const anchored = this.requireCard(roomId, anchoredObjectId);
    if (anchored.type !== 'prototype') {
      throw invalid(`comment ${comment.id} is pinned to a ${anchored.type}, not a prototype`);
    }
    const anchoredRevisionId = comment.anchor.revisionId;
    if (anchoredRevisionId === null) {
      throw invalid(`comment ${comment.id} is not anchored to a revision of ${anchored.id}`);
    }
    this.requireRevisionOf(anchored.id, anchoredRevisionId);

    const edges = this.repository.edges(roomId);
    const upstream = edges.filter(
      (edge) =>
        edge.to.objectId === anchored.id &&
        edge.from.objectId !== anchored.id &&
        (edge.relation === 'drives' || edge.relation === 'revises') &&
        this.canReceiveReverseRipple(roomId, edge.from.objectId),
    );
    if (upstream.length === 0) {
      throw invalid(
        `comment ${comment.id} has no reverse edge from ${anchored.id} to a brief or tasks card`,
      );
    }
    // Both reachable upstream cards are proposed to: a brief and the tasks derived
    // from it are separate cards, and the comment usually concerns both.
    const targets = new Map<ObjectId, (typeof upstream)[number]>();
    for (const edge of upstream) {
      if (targets.has(edge.from.objectId)) continue;
      targets.set(edge.from.objectId, edge);
    }

    const existing = this.repository.proposals(roomId);
    const proposals: Proposal[] = [];
    const createdProposalIds: ProposalId[] = [];
    for (const edge of targets.values()) {
      const target = this.requireCard(roomId, edge.from.objectId);
      this.permit(session, 'revision.propose', roomId, target.ownerSponsorId);
      const already = existing.find(
        (proposal) =>
          proposal.origin.kind === 'reverse-ripple' &&
          proposal.origin.commentId === comment.id &&
          proposal.objectId === target.id,
      );
      if (already !== undefined) {
        proposals.push(already);
        continue;
      }
      const targetHead = this.repository.headRevision(target.id);
      if (targetHead === null) throw invalid(`card ${target.id} has no revisions`);
      const origin = reverseRippleOrigin({
        sourceObjectId: anchored.id,
        sourceRevisionId: anchoredRevisionId,
        edgeId: edge.id,
        commentId: comment.id,
      });
      this.validateOrigin(roomId, target.id, origin);
      const payload = await this.draftRipple({
        dependent: target,
        dependentHead: targetHead,
        source: anchored,
        sourceRevision: this.requireRevisionOf(anchored.id, anchoredRevisionId),
        comment,
      });
      const proposal = this.persistProposal(session, roomId, {
        objectId: target.id,
        baseRevisionId: targetHead.revisionId,
        payload,
        origin,
      });
      proposals.push(proposal);
      createdProposalIds.push(proposal.id);
    }
    return RippleResponse.parse({ proposals, createdProposalIds });
  }

  /**
   * "Needs my attention": only what this caller's sponsor must act on, every entry
   * naming the revision it is about. The query is sponsor-scoped, not actor-scoped, so
   * the sponsor's own agent reads the same inbox: the promotion entry is named as a
   * human act in its kind rather than hidden from the agent.
   */
  attention(session: Session, roomId: RoomId): AttentionReport {
    const room = this.requireRoom(roomId);
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    const sponsorId = session.actor.sponsorId;
    const owned = new Set<ObjectId>();
    for (const card of this.repository.cards(roomId)) {
      if (card.ownerSponsorId === sponsorId) owned.add(card.id);
    }
    const heads = this.repository.headsForRoom(roomId);
    const entries: AttentionEntry[] = [];

    for (const review of this.repository.reviews(roomId)) {
      if (review.reviewerSponsorId !== sponsorId) continue;
      if (review.verdict !== 'pending' && review.verdict !== 'changes_suggested') continue;
      entries.push({
        kind: 'review-awaiting-verdict',
        objectId: review.objectId,
        revisionId: review.revisionId,
        reviewId: review.id,
        verdict: review.verdict,
        requestedBy: review.requestedBy,
        createdAt: review.createdAt,
      });
    }

    for (const record of evaluateStaleness(this.repository.edges(roomId), heads, now())) {
      if (!owned.has(record.objectId)) continue;
      const head = heads.get(record.objectId);
      if (head === undefined) continue;
      entries.push({
        kind: 'stale-card',
        objectId: record.objectId,
        revisionId: head,
        edgeId: record.edgeId,
        sourceObjectId: record.sourceObjectId,
        staleSinceRevisionId: record.staleSinceRevisionId,
        detectedAt: record.detectedAt,
      });
    }

    // A proposal the room moved under: it appears in its author's inbox with both
    // revisions and a reason, because the author is the one who can re-base it. The
    // reason names the act, and the MCP tool passes it through unchanged.
    for (const proposal of this.repository.proposals(roomId)) {
      if (proposal.status !== 'open' || proposal.author.sponsorId !== sponsorId) continue;
      // A row-scoped proposal is not pinned to the whole card, so a sibling row
      // moving does not make it stale: that is the whole point of the row scope.
      if (proposal.rowScope !== undefined) continue;
      const head = heads.get(proposal.objectId);
      if (head === undefined || head === proposal.baseRevisionId) continue;
      entries.push({
        kind: 'stale-proposal',
        objectId: proposal.objectId,
        revisionId: proposal.baseRevisionId,
        proposalId: proposal.id,
        baseRevisionId: proposal.baseRevisionId,
        headRevisionId: head,
        author: proposal.author,
        origin: proposal.origin,
        reason: `the card moved past the revision this proposal was drafted on: it was based on ${proposal.baseRevisionId} and the head is now ${head}, so it cannot be decided until it is re-based`,
        detectedAt: now(),
      });
    }

    for (const proposal of this.repository.proposals(roomId)) {
      if (proposal.status !== 'open' || !owned.has(proposal.objectId)) continue;
      entries.push({
        kind: 'proposal-awaiting-human-decision',
        objectId: proposal.objectId,
        revisionId: proposal.baseRevisionId,
        proposalId: proposal.id,
        origin: proposal.origin,
        author: proposal.author,
        createdAt: proposal.createdAt,
      });
    }

    const rank = (kind: AttentionEntryKind): number => ATTENTION_ENTRY_ORDER.indexOf(kind);
    entries.sort((left, right) => {
      const byKind = rank(left.kind) - rank(right.kind);
      return byKind !== 0 ? byKind : attentionKey(left).localeCompare(attentionKey(right));
    });

    return AttentionReport.parse({ roomId, sponsorId, actor: session.actor, entries });
  }

  // --- pin comments ---------------------------------------------------------

  pinComment(session: Session, roomId: RoomId, input: PinCommentBody): PinComment {
    if (session.token.share !== undefined) {
      // A share link pins on the one card it names, and the protocol's share rule is
      // what refuses any other: asking with the anchor's card makes a different card
      // a `missing-scope` refusal rather than a route-level guess.
      const anchored = input.anchor.objectId;
      const ownerSponsorId =
        anchored === null ? session.token.sponsorId : this.requireCard(roomId, anchored).ownerSponsorId;
      this.permitShare(session, 'comment.pin', roomId, anchored, ownerSponsorId);
    } else {
      this.permit(session, 'revision.propose', roomId, session.actor.sponsorId);
    }
    this.validateAnchor(roomId, input.anchor);
    if (input.parentCommentId !== null) {
      const parent = this.repository.comment(input.parentCommentId);
      if (parent === null || parent.roomId !== roomId) {
        throw invalid(`parent comment ${input.parentCommentId} is not in room ${roomId}`);
      }
    }
    const createdAt = now();
    const comment = PinComment.parse({
      id: newCommentId(),
      roomId,
      anchor: input.anchor,
      author: session.actor,
      body: input.body,
      parentCommentId: input.parentCommentId,
      resolved: false,
      createdAt,
      updatedAt: createdAt,
    });
    this.repository.insertComment(comment);
    this.hub.publish(roomId, (seq) => ({ type: 'server.commentPinned', seq, comment }));
    return comment;
  }

  // --- sections --------------------------------------------------------------

  /**
   * The sections a prototype revision is made of, read out of its TSX by the same parser
   * a compose uses. The rule is the protocol's (`PrototypeSection`): the JSX elements
   * directly inside the root the default export returns, keyed by `id`, then
   * `data-section`, then `<tag>#<n>`.
   */
  sections(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    revisionId: RevisionId,
  ): PrototypeSectionIndex {
    const card = this.requireCard(roomId, objectId);
    this.permit(session, 'room.read', roomId, card.ownerSponsorId);
    const revision = this.repository.revision(revisionId);
    if (revision === null || revision.objectId !== objectId) {
      throw notFound(`revision ${revisionId} does not belong to ${objectId}`);
    }
    if (revision.payload.type !== 'prototype') {
      throw invalid(`revision ${revisionId} is a ${revision.payload.type}, which has no sections`);
    }
    return PrototypeSectionIndex.parse({
      objectId,
      revisionId,
      sections: sectionIndexOf(revision.payload.source.js),
    });
  }

  // --- the kit, and the kit after a kit --------------------------------------

  /**
   * `kiln_pull_accepted`, and the export route behind it. Without `since` it is the whole
   * kit plus the manifest of the revisions it represents. With `since` it is only the
   * cards whose accepted revision moved, a changelog saying from what to what and who
   * accepted it, and the new manifest — and a `since` that cannot be honoured is a named
   * refusal rather than a full pull, because a full pull where a delta was asked for
   * would overwrite the work the caller already has.
   */
  pullAccepted(
    session: Session,
    roomId: RoomId,
    input: { readonly objectIds?: readonly ObjectId[]; readonly since?: unknown },
  ): PullAcceptedOutput {
    const snapshot = this.snapshot(session, roomId);
    const scope = input.objectIds === undefined ? {} : { objectIds: input.objectIds };
    if (input.since === undefined) {
      return PullAcceptedOutput.parse({
        kit: buildProjectKit(snapshot, scope),
        manifest: buildKitManifest(snapshot),
        changelog: [],
      });
    }
    const delta = buildKitDelta(snapshot, input.since, scope);
    if (!delta.ok) {
      const reason = delta.refusal.reason;
      switch (delta.refusal.kind) {
        case 'invalid':
          throw manifestInvalid(reason);
        case 'unknown-revision':
          throw manifestUnknownRevision(reason);
        case 'foreign-room':
          throw manifestForeignRoom(reason);
      }
    }
    return PullAcceptedOutput.parse({
      kit: delta.kit,
      manifest: delta.manifest,
      changelog: delta.changelog,
    });
  }

  // --- the approval queue ----------------------------------------------------

  /**
   * The owner's backlog, ordered by what can actually be cleared: proposals whose
   * checks all pass first, then those with no checks to run, then failing ones, and
   * stale ones last because they are not ready at all. The order is computed on every
   * read, not stored, so it cannot go out of date.
   */
  approvals(session: Session, roomId: RoomId): ApprovalQueue {
    this.permit(session, 'room.read', roomId, this.requireRoom(roomId).ownerSponsorId);
    const decider = session.actor.sponsorId;
    const heads = new Map<ObjectId, RevisionId>();
    for (const card of this.repository.cards(roomId)) {
      const head = this.repository.headRevision(card.id);
      if (head !== null) heads.set(card.id, head.revisionId);
    }
    const entries: ApprovalEntryInput[] = [];
    for (const proposal of this.repository.proposals(roomId)) {
      if (proposal.status !== 'open') continue;
      const card = this.repository.card(proposal.objectId);
      if (card === null) continue;
      // Only the sponsor who must decide sees it: the card's owner, or the human the
      // owner delegated it to. Nobody else's backlog is anybody else's business.
      if (this.deciderOf(card) !== decider) continue;
      const head = heads.get(card.id);
      const baseIsHead = head !== undefined && head === proposal.baseRevisionId;
      // A row-scoped proposal lands by applying its row to the head, so a moved head
      // does not make it stale: that is L12c-1's whole point.
      const stale = !baseIsHead && proposal.rowScope === undefined;
      const checks = this.approvalChecks(proposal);
      const ready = !stale && checks.status === 'passing';
      const rank = stale ? 3 : checks.status === 'passing' ? 0 : checks.status === 'none' ? 1 : 2;
      entries.push({
        proposal,
        card,
        checks,
        baseIsHead,
        stale,
        ready,
        reason: stale
          ? 'the card moved past the revision this proposal was drafted on, so it needs a re-base before it can be decided'
          : checks.status === 'failing'
            ? `its checks are failing (${checks.failing.join('; ')}), so it is not ready to accept`
            : checks.status === 'none'
              ? 'it has no checks to run, so accepting it is a judgement call rather than a measured pass'
              : 'every check passes',
        rank,
      });
    }
    entries.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const byCreated = a.proposal.createdAt.localeCompare(b.proposal.createdAt);
      return byCreated !== 0 ? byCreated : a.proposal.id.localeCompare(b.proposal.id);
    });
    return ApprovalQueue.parse({
      roomId,
      entries: entries.map(({ rank: _rank, ...entry }) => entry),
    });
  }

  /**
   * Clears the backlog in one transaction: exactly the proposals that are ready are
   * accepted, and every other named id comes back with the reason it was not. Nothing
   * partial is written. A human is the only caller, and that check runs before any id
   * is looked up, so an agent learns nothing by trying.
   */
  acceptApprovals(
    session: Session,
    roomId: RoomId,
    input: AcceptApprovalsBody,
  ): AcceptApprovalsResponse {
    this.permit(session, 'room.read', roomId, this.requireRoom(roomId).ownerSponsorId);
    const human = requireHuman(session, 'accepting a batch of proposals');
    const createdAt = now();
    const accepted: { proposalId: ProposalId; revision: Revision; decision: Decision }[] = [];
    const refused: { proposalId: ProposalId; code: string; reason: string }[] = [];
    const landings: {
      readonly proposal: Proposal;
      readonly card: Card;
      readonly head: Revision;
      readonly payload: SharedRevisionPayload;
    }[] = [];

    for (const proposalId of input.proposalIds) {
      const proposal = this.repository.proposal(proposalId);
      if (proposal === null || proposal.roomId !== roomId) {
        refused.push({ proposalId, code: 'not-found', reason: `no proposal ${proposalId} in this room` });
        continue;
      }
      const card = this.repository.card(proposal.objectId);
      if (card === null) {
        refused.push({ proposalId, code: 'not-found', reason: `card ${proposal.objectId} no longer exists` });
        continue;
      }
      const decider = this.deciderOf(card);
      if (decider !== human.sponsorId) {
        refused.push({
          proposalId,
          code: 'not-yours-to-decide',
          reason: `card ${card.id} is decided by ${decider}, not by ${human.sponsorId}`,
        });
        continue;
      }
      if (proposal.status !== 'open') {
        refused.push({
          proposalId,
          code: 'not-open',
          reason: `proposal ${proposalId} is ${proposal.status}`,
        });
        continue;
      }
      const head = this.repository.headRevision(card.id);
      if (head === null) {
        refused.push({ proposalId, code: 'invalid', reason: `card ${card.id} has no revisions` });
        continue;
      }
      if (proposal.baseRevisionId !== head.revisionId && proposal.rowScope === undefined) {
        refused.push({
          proposalId,
          code: 'stale-base',
          reason: `it was drafted on ${proposal.baseRevisionId} and the head is now ${head.revisionId}`,
        });
        continue;
      }
      const checks = this.approvalChecks(proposal);
      if (checks.status !== 'passing') {
        refused.push({
          proposalId,
          code: checks.status === 'failing' ? 'checks-failing' : 'checks-missing',
          reason:
            checks.status === 'failing'
              ? `checks failing: ${checks.failing.join('; ')}`
              : 'it has no checks to run, so a batch accept cannot vouch for it',
        });
        continue;
      }
      const payload = this.acceptedPayload(head, proposal);
      if (payload === null) {
        refused.push({
          proposalId,
          code: 'invalid',
          reason: `its row ${proposal.rowScope?.rowId ?? 'change'} is no longer on the card`,
        });
        continue;
      }
      landings.push({ proposal, card, head, payload });
    }

    // One transaction: every accepted proposal's revision, decision and status move
    // together, so a failure anywhere leaves the backlog exactly as it was.
    this.repository.transaction(() => {
      for (const landing of landings) {
        const revision = Revision.parse({
          revisionId: newRevisionId(),
          objectId: landing.card.id,
          parentRevisionId: landing.head.revisionId,
          seq: landing.head.seq + 1,
          author: human,
          payload: landing.payload,
          createdAt,
        });
        const decision = Decision.parse({
          id: newDecisionId(),
          objectId: landing.card.id,
          revisionId: revision.revisionId,
          baseRevisionId: landing.head.revisionId,
          kind: 'approve',
          decidedBy: human,
          rationale: `accepted from the approval queue: ${landing.proposal.id}`,
          origin: 'approval-queue',
          createdAt,
        });
        this.repository.insertRevision(revision, roomId);
        this.repository.updateCardContent(landing.card.id, landing.payload, createdAt);
        this.repository.insertDecision(decision, roomId);
        this.repository.updateProposalStatus(landing.proposal.id, 'accepted', createdAt);
        accepted.push({ proposalId: landing.proposal.id, revision, decision });
      }
    });

    for (const entry of accepted) {
      const revision = entry.revision;
      this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision }));
      this.hub.publish(roomId, (seq) => ({
        type: 'server.cardDelta',
        seq,
        delta: { op: 'upsert', card: this.requireCard(roomId, revision.objectId) },
      }));
    }
    if (accepted.length > 0) this.publishSnapshot(roomId);
    return AcceptApprovalsResponse.parse({ roomId, accepted, refused });
  }

  /** The payload an accepted proposal lands: its own, or its row applied to the head. */
  private acceptedPayload(head: Revision, proposal: Proposal): SharedRevisionPayload | null {
    if (proposal.rowScope !== undefined) {
      if (head.payload.type !== 'tasks') return null;
      try {
        return SharedRevisionPayload.parse(applyRowChange(head.payload, proposal.rowScope));
      } catch {
        return null;
      }
    }
    return proposal.payload;
  }

  /**
   * What the checks say about a proposal's own draft, not about the head: a prototype
   * draft is measured with the same deterministic evaluator the check bar uses, and a
   * card type with no check bar has nothing to measure.
   */
  private approvalChecks(proposal: Proposal): ApprovalChecks {
    const payload = proposal.payload;
    if (payload.type !== 'prototype') return { status: 'none' };
    const outcomes = staticCheckEvaluator.evaluate(payload.source, payload.checkBar);
    const labels = new Map(payload.checkBar.map((check) => [check.checkId, check.label]));
    const total = outcomes.length;
    const passed = outcomes.filter((outcome) => outcome.status === 'passed').length;
    // The label is what a human reads in the queue; the id is only a fallback.
    const failing = outcomes
      .filter((outcome) => outcome.status !== 'passed')
      .map((outcome) => `${labels.get(outcome.checkId) ?? outcome.checkId}: ${outcome.status}`);
    if (total === 0) return { status: 'none' };
    return failing.length === 0
      ? { status: 'passing', passed, total }
      : { status: 'failing', passed, total, failing };
  }

  // --- delegates -------------------------------------------------------------

  /**
   * The card owner names the human who may decide this card's proposals. The log is
   * append-only, so a hand-over and its reversal are both visible with who made them.
   * A delegate is a human member: an agent is not a sponsor and cannot be named, and
   * an agent token cannot name anyone.
   */
  setCardDelegate(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    input: SetCardDelegateBody,
  ): CardDelegateResponse {
    const card = this.requireCard(roomId, objectId);
    this.permit(session, 'object.write', roomId, card.ownerSponsorId);
    const human = requireHuman(session, 'naming a delegate');
    if (input.sponsorId !== null) {
      const named = this.repository.sponsor(input.sponsorId);
      if (named === null) {
        throw invalid(
          `${input.sponsorId} is not a sponsor in this room: only a human member can be a delegate`,
        );
      }
      this.requireMembership(roomId, named.id);
    }
    const createdAt = now();
    this.repository.insertDelegate({
      id: newDelegateId(),
      roomId,
      objectId,
      sponsorId: input.sponsorId,
      setBy: human,
      createdAt,
    });
    this.publishSnapshot(roomId);
    return CardDelegateResponse.parse({
      objectId,
      delegate: input.sponsorId === null ? null : this.repository.sponsor(input.sponsorId),
      setBy: human.sponsorId,
      updatedAt: createdAt,
    });
  }

  /** Who decides this card: its owner, unless the owner delegated it to a human. */
  private deciderOf(card: Card): SponsorId {
    const delegation = this.repository.delegateFor(card.id);
    if (delegation === null || delegation.sponsorId === null) return card.ownerSponsorId;
    return delegation.sponsorId;
  }

  // --- task rows ------------------------------------------------------------

  /**
   * A tasks card is one revisioned unit but its rows are worked independently, so a
   * claim or a status move is a **row-scoped** proposal: it changes one row, it never
   * goes stale when a sibling row moves, and it lands by applying that one change to
   * the head as it is at decision time. Two agents claiming two different rows
   * therefore both land, each touching only its own row.
   */
  claimTask(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    rowId: ItemId,
    input: ClaimTaskBody,
  ): TaskRowOutcome {
    const card = this.requireCard(roomId, objectId);
    const content = this.tasksContent(card);
    this.permit(session, 'revision.propose', roomId, card.ownerSponsorId);
    const claimedFor = input.sponsorId ?? session.actor.sponsorId;
    if (claimedFor !== session.actor.sponsorId) {
      throw forbidden(
        `a claim is always for the caller's own sponsor: ${session.actor.sponsorId} cannot claim a row for ${claimedFor}`,
      );
    }
    const row = this.requireRow(content, rowId);
    const holder = row.owner;
    if (holder !== null && holder.sponsorId !== session.actor.sponsorId) {
      throw conflict(
        `task row ${rowId} is already claimed by ${holder.sponsorId}; the owner can reassign it, or the holder can release it`,
      );
    }
    return this.applyOrProposeRow(session, roomId, card, content, {
      rowId,
      changes: { owner: session.actor },
    });
  }

  /** A row's status, on the same path: self-serve applies, everything else asks. */
  updateTaskStatus(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    rowId: ItemId,
    input: UpdateTaskStatusBody,
  ): TaskRowOutcome {
    const card = this.requireCard(roomId, objectId);
    const content = this.tasksContent(card);
    this.permit(session, 'revision.propose', roomId, card.ownerSponsorId);
    this.requireRow(content, rowId);
    return this.applyOrProposeRow(session, roomId, card, content, {
      rowId,
      changes: { status: TaskStatus.parse(input.status) },
    });
  }

  /**
   * The card owner loosens one row: claim and status on it need no approval from
   * here on. It is the owner's own edit, so it lands at once and the revision records
   * who made the row self-serve.
   */
  setRowSelfServe(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    rowId: ItemId,
    input: SetRowSelfServeBody,
  ): TaskRowOutcome {
    const card = this.requireCard(roomId, objectId);
    const content = this.tasksContent(card);
    this.permit(session, 'object.write', roomId, card.ownerSponsorId);
    this.requireRow(content, rowId);
    const applied = this.applyRowAndLand(session, roomId, card, {
      rowId,
      changes: { selfServe: input.selfServe },
    });
    return { status: 'applied', card: applied.card, revision: applied.revision };
  }

  /**
   * The owner's decision on a row-scoped proposal. `revision.approve` is human-only and
   * owner-only, so an agent holding every scope is refused here; the change is applied
   * to the head as it is now, which is why a base that moved does not refuse it.
   */
  landRowProposal(session: Session, roomId: RoomId, proposalId: ProposalId): TaskRowOutcome {
    const proposal = this.repository.proposal(proposalId);
    if (proposal === null || proposal.roomId !== roomId) {
      throw notFound(`no proposal ${proposalId} in room ${roomId}`);
    }
    const card = this.requireCard(roomId, proposal.objectId);
    const scope = proposal.rowScope;
    if (scope === undefined) {
      throw invalid(`proposal ${proposalId} is not row-scoped; decide it as a revision`);
    }
    if (proposal.status !== 'open') {
      throw conflict(`proposal ${proposalId} is ${proposal.status}, so there is nothing to land`);
    }
    this.permit(session, 'revision.approve', roomId, card.ownerSponsorId);
    const applied = this.applyRowAndLand(session, roomId, card, scope, proposal.id);
    return { status: 'applied', card: applied.card, revision: applied.revision };
  }

  /** A tasks card's content, or a named refusal: rows live on tasks cards only. */
  private tasksContent(card: Card): TasksContent {
    if (card.type !== 'tasks') {
      throw invalid(`card ${card.id} is a ${card.type}, and only a tasks card has rows`);
    }
    // The card carries placement as well as content; the content schema is the part
    // a row change is applied to.
    return TasksContent.parse({ type: 'tasks', title: card.title, rows: card.rows });
  }

  private requireRow(content: TasksContent, rowId: ItemId) {
    const row = content.rows.find((candidate) => candidate.id === rowId);
    if (row === undefined) throw notFound(`card ${content.title} has no row ${rowId}`);
    return row;
  }

  /** Self-serve applies at once; a normal row asks the owner. Never both. */
  private applyOrProposeRow(
    session: Session,
    roomId: RoomId,
    card: Card,
    content: TasksContent,
    scope: RowScope,
  ): TaskRowOutcome {
    const row = this.requireRow(content, scope.rowId);
    if (row.selfServe === true) {
      const applied = this.applyRowAndLand(session, roomId, card, scope);
      return { status: 'applied', card: applied.card, revision: applied.revision };
    }
    const head = this.repository.headRevision(card.id);
    if (head === null) throw invalid(`card ${card.id} has no revisions`);
    const proposal = this.persistProposal(session, roomId, {
      objectId: card.id,
      baseRevisionId: head.revisionId,
      payload: SharedRevisionPayload.parse(applyRowChange(content, scope)),
      origin: { kind: 'direct' },
      rowScope: scope,
    });
    return { status: 'proposed', proposal };
  }

  /**
   * One row applied to the head as it is now, appended as a normal revision so History
   * and replay see exactly what happened, in order. The read of the head and the append
   * happen with no await between them, so two claims in one process cannot take the
   * same sequence number.
   */
  private applyRowAndLand(
    session: Session,
    roomId: RoomId,
    card: Card,
    scope: RowScope,
    acceptProposalId?: ProposalId,
  ): { readonly card: Card; readonly revision: Revision } {
    const head = this.repository.headRevision(card.id);
    if (head === null) throw invalid(`card ${card.id} has no revisions`);
    if (head.payload.type !== 'tasks') {
      throw invalid(`card ${card.id} is a ${head.payload.type}, and only a tasks card has rows`);
    }
    const payload = SharedRevisionPayload.parse(applyRowChange(head.payload, scope));
    const createdAt = now();
    const revision = Revision.parse({
      revisionId: newRevisionId(),
      objectId: card.id,
      parentRevisionId: head.revisionId,
      seq: head.seq + 1,
      author: session.actor,
      payload,
      createdAt,
    });
    this.repository.transaction(() => {
      this.repository.insertRevision(revision, roomId);
      this.repository.updateCardContent(card.id, payload, createdAt);
      if (acceptProposalId !== undefined) {
        this.repository.updateProposalStatus(acceptProposalId, 'accepted', createdAt);
      }
    });
    const updated = this.requireCard(roomId, card.id);
    this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision }));
    this.hub.publish(roomId, (seq) => ({
      type: 'server.cardDelta',
      seq,
      delta: { op: 'upsert', card: updated },
    }));
    this.publishSnapshot(roomId);
    return { card: updated, revision };
  }

  // --- share links ----------------------------------------------------------

  /**
   * A preview link, not a session. The owner (or the head revision's author) mints a
   * token bound to one card: it reads that card's head revision and comments and pins
   * a comment under a guest name, and the protocol's own capability rule refuses every
   * other act, card and room. The guest is a sponsor so a comment has a real author,
   * but it is not a member: it never sees the room.
   */
  shareCard(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    input: CreateShareBody,
  ): ShareGrantResponse {
    const card = this.requireCard(roomId, objectId);
    const human = this.requireShareAuthority(session, roomId, card);

    const displayName = input.displayName ?? DEFAULT_SHARE_DISPLAY_NAME;
    const issuedAt = now();
    const guest = Sponsor.parse({
      id: newSponsorId(),
      displayName,
      ...inviteSponsorIdentity(displayName, this.repository.sponsorsForRoom(roomId)),
    });
    const minted = this.mintToken({
      roomId,
      sponsorId: guest.id,
      scopes: SHARE_SCOPES,
      actor: { kind: 'human', sponsorId: guest.id },
      issuedAt,
      ttlSeconds: input.ttlSeconds ?? SHARE_TTL_SECONDS,
      share: { objectId },
    });
    this.repository.transaction(() => {
      this.repository.insertSponsor(guest);
      this.repository.insertToken(minted.secretHash, minted.stored);
    });
    return ShareGrantResponse.parse({
      token: minted.secret,
      scopedToken: minted.stored.token,
      share: {
        objectId,
        sponsorId: guest.id,
        displayName,
        expiresAt: minted.stored.token.expiresAt,
        sharedBy: human.sponsorId,
      },
    });
  }

  /** The same human ends the link; the next call with that bearer is a plain 401. */
  revokeShare(
    session: Session,
    roomId: RoomId,
    objectId: ObjectId,
    tokenId: string,
  ): ShareRevocationResponse {
    const card = this.requireCard(roomId, objectId);
    this.requireShareAuthority(session, roomId, card);
    const stored = this.repository.tokenById(tokenId);
    if (
      stored === null ||
      stored.token.roomId !== roomId ||
      stored.token.share?.objectId !== objectId
    ) {
      throw notFound(`no share link ${tokenId} on card ${objectId}`);
    }
    this.repository.deleteTokenById(tokenId);
    return ShareRevocationResponse.parse({
      tokenId: stored.token.tokenId,
      objectId,
      revokedAt: now(),
    });
  }

  /**
   * What the standalone preview reads: the card, its head revision and its comments.
   * A member reads it behind their own membership; a share token reads it behind the
   * one card it names, and nothing else in the room is in the answer.
   */
  sharePreview(session: Session, roomId: RoomId, objectId: ObjectId): CardPreviewResponse {
    const card = this.requireCard(roomId, objectId);
    if (session.token.share !== undefined) {
      this.permitShare(session, 'object.read', roomId, objectId, card.ownerSponsorId);
    } else {
      this.permit(session, 'object.read', roomId, card.ownerSponsorId);
    }
    const revision = this.repository.headRevision(objectId);
    if (revision === null) throw notFound(`card ${objectId} has no revision`);
    const comments = this.repository
      .comments(roomId)
      .filter((comment) => comment.anchor.objectId === objectId);
    // The names this page renders, and only those: the head revision's author and
    // every comment's author, deduplicated. A guest is here without being presence.
    const authorIds = [...new Set([revision.author.sponsorId, ...comments.map((c) => c.author.sponsorId)])];
    const authors = authorIds
      .map((sponsorId) => this.repository.sponsor(sponsorId))
      .filter((sponsor): sponsor is Sponsor => sponsor !== null);
    return CardPreviewResponse.parse({ card, revision, comments, authors });
  }

  /**
   * The token half of the gate for a share link, without the membership half: a guest
   * sponsor is not a member by design, and the token's own binding is the authority.
   */
  private permitShare(
    session: Session,
    action: CapabilityAction,
    roomId: RoomId,
    objectId: ObjectId | null,
    ownerSponsorId: SponsorId,
  ): void {
    this.requireRoom(roomId);
    authorize(session, action, {
      roomId,
      ownerSponsorId,
      ...(objectId === null ? {} : { objectId }),
    });
  }

  /** Owner, or the sponsor whose revision is the card's head. A human act, always. */
  private requireShareAuthority(
    session: Session,
    roomId: RoomId,
    card: Card,
  ): HumanActor {
    this.permit(session, 'object.read', roomId, card.ownerSponsorId);
    const human = requireHuman(session, 'sharing a card');
    const head = this.repository.headRevision(card.id);
    const authored = head !== null && head.author.sponsorId === human.sponsorId;
    if (human.sponsorId !== card.ownerSponsorId && !authored) {
      throw forbidden(
        `only the card's owner ${card.ownerSponsorId} or the author of its head revision can share ${card.id}`,
      );
    }
    return human;
  }

  // --- reviews --------------------------------------------------------------

  requestReview(session: Session, roomId: RoomId, input: RequestReviewBody): ReviewRequest {
    const card = this.requireCard(roomId, input.objectId);
    this.permit(session, 'review.request', roomId, card.ownerSponsorId);
    this.requireRevisionOf(input.objectId, input.revisionId);
    if (this.repository.membership(roomId, input.reviewerSponsorId) === null) {
      throw invalid(`sponsor ${input.reviewerSponsorId} is not a member of room ${roomId}`);
    }
    const review = ReviewRequest.parse({
      id: newReviewId(),
      roomId,
      objectId: input.objectId,
      revisionId: input.revisionId,
      requestedBy: session.actor,
      reviewerSponsorId: input.reviewerSponsorId,
      verdict: 'pending',
      findings: [],
      createdAt: now(),
      decidedAt: null,
    });
    this.repository.insertReview(review);
    this.publishSnapshot(roomId);
    return review;
  }

  recordReviewVerdict(
    session: Session,
    roomId: RoomId,
    reviewId: ReviewId,
    input: RecordReviewVerdictBody,
  ): ReviewRequest {
    const review = this.repository.review(reviewId);
    if (review === null || review.roomId !== roomId) {
      throw notFound(`review ${reviewId} is not in room ${roomId}`);
    }
    this.permit(session, 'review.request', roomId, session.actor.sponsorId);
    if (review.reviewerSponsorId !== session.actor.sponsorId) {
      throw forbidden(`only the requested reviewer ${review.reviewerSponsorId} can answer ${reviewId}`);
    }
    // An approval promotes, so it is a human act: an agent reviewer may record
    // `pending` or `changes_suggested` findings and can never approve its own work.
    if (input.verdict === 'approved') requireHuman(session, 'approving a review');
    const updated = this.repository.recordReviewVerdict(
      reviewId,
      input.verdict,
      input.findings,
      now(),
    );
    this.publishSnapshot(roomId);
    return updated;
  }

  // --- decisions ------------------------------------------------------------

  recordDecision(session: Session, roomId: RoomId, input: RecordDecisionBody): Decision {
    const card = this.requireCard(roomId, input.objectId);
    const action = DECISION_ACTIONS[input.kind];
    if (action === null) {
      throw invalid(
        `${input.kind} closes an autoresearch trial and is recorded by the loop surface, not as a room decision`,
      );
    }
    // `revision.approve|decline|restore` are human-only inside checkCapability, so
    // an agent holding every scope is refused here.
    this.permit(session, action, roomId, card.ownerSponsorId);
    const head = this.repository.headRevision(input.objectId);
    if (head === null) throw invalid(`card ${input.objectId} has no revisions`);
    const target = this.repository.revision(input.revisionId);
    if (target === null || target.objectId !== input.objectId) {
      throw invalid(`revision ${input.revisionId} does not belong to ${input.objectId}`);
    }
    if (input.baseRevisionId !== head.revisionId) {
      throw staleBaseConflict({
        objectId: input.objectId,
        baseRevisionId: input.baseRevisionId,
        currentRevisionId: head.revisionId,
      });
    }
    if (input.proposalId !== undefined && input.kind === 'restore') {
      throw invalid(`a restore decision does not answer a proposal; restore the revision itself`);
    }
    // A decision answers a proposal when it names one. An approve or a decline that
    // names none still closes the open proposals drafted on the same base, because a
    // human answering that base has answered them: a declined proposal is `rejected`
    // and its card's head is left exactly as it was.
    const answered = this.answeredProposals(roomId, input);
    const decidedBy = requireHuman(session, 'recording a decision');
    const createdAt = now();
    const decision = Decision.parse({
      id: newDecisionId(),
      objectId: input.objectId,
      revisionId: input.revisionId,
      baseRevisionId: input.baseRevisionId,
      kind: input.kind,
      decidedBy,
      rationale: input.rationale,
      origin: input.kind === 'restore' ? 'restore' : 'revision-compare',
      createdAt,
    });
    const restored: Revision | null = this.repository.transaction(() => {
      this.repository.insertDecision(decision, roomId);
      const status = input.kind === 'decline' ? 'rejected' : 'accepted';
      for (const proposal of answered) {
        this.repository.updateProposalStatus(proposal.id, status, createdAt);
      }
      if (input.kind !== 'restore') return null;
      // Restore appends: the chain is append-only, so the old payload comes back as
      // a new revision rather than as a rewrite of history.
      const restoreRevision = Revision.parse({
        revisionId: newRevisionId(),
        objectId: input.objectId,
        parentRevisionId: head.revisionId,
        seq: head.seq + 1,
        author: decidedBy,
        payload: target.payload,
        createdAt,
      });
      this.repository.insertRevision(restoreRevision, roomId);
      this.repository.updateCardContent(input.objectId, target.payload, createdAt);
      return restoreRevision;
    });
    if (restored !== null) {
      const landed = restored;
      this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision: landed }));
      this.hub.publish(roomId, (seq) => ({
        type: 'server.cardDelta',
        seq,
        delta: { op: 'upsert', card: this.requireCard(roomId, input.objectId) },
      }));
      this.publishStaleness(roomId, input.objectId);
    }
    this.publishSnapshot(roomId);
    return decision;
  }

  // --- branches -------------------------------------------------------------

  createBranch(session: Session, roomId: RoomId, input: CreateBranchBody): Branch {
    const card = this.requireCard(roomId, input.objectId);
    this.permit(session, 'revision.propose', roomId, card.ownerSponsorId);
    this.requireRevisionOf(input.objectId, input.fromRevisionId);
    const branch = Branch.parse({
      id: newBranchId(),
      roomId,
      objectId: input.objectId,
      name: input.name,
      parentRevisionId: input.fromRevisionId,
      headRevisionId: input.fromRevisionId,
      createdBy: session.actor,
      createdAt: now(),
    });
    this.repository.insertBranch(branch);
    return branch;
  }

  // --- cherry-pick merges ---------------------------------------------------

  createMerge(session: Session, roomId: RoomId, input: CreateMergeBody): CherryPickRequest {
    this.requireCard(roomId, input.sourceObjectId);
    const targetCard = this.requireCard(roomId, input.targetObjectId);
    this.permit(session, 'revision.propose', roomId, targetCard.ownerSponsorId);
    this.requireRevisionOf(input.sourceObjectId, input.sourceRevisionId);
    this.requireRevisionOf(input.targetObjectId, input.targetRevisionId);
    const createdAt = now();
    const merge = CherryPickRequest.parse({
      id: newMergeRequestId(),
      roomId,
      sourceBranchId: input.sourceBranchId ?? null,
      sourceObjectId: input.sourceObjectId,
      sourceRevisionId: input.sourceRevisionId,
      targetObjectId: input.targetObjectId,
      targetRevisionId: input.targetRevisionId,
      parts: input.parts,
      candidateRevisionId: null,
      conflict: 'none',
      status: 'ready',
      requestedBy: session.actor,
      acceptedBy: null,
      createdAt,
      updatedAt: createdAt,
    });
    this.repository.insertMerge(merge);
    this.publishSnapshot(roomId);
    return merge;
  }

  /**
   * Promotion. The candidate content is the one the server composed and stored in
   * `synthesize`; nothing a client sends can become the accepted revision, and only a
   * human may accept. A target that has moved past the merge's own work is a 409.
   */
  acceptMerge(session: Session, roomId: RoomId, mergeId: MergeRequestId): CherryPickRequest {
    const merge = this.repository.merge(mergeId);
    if (merge === null || merge.roomId !== roomId) {
      throw notFound(`merge ${mergeId} is not in room ${roomId}`);
    }
    const targetCard = this.requireCard(roomId, merge.targetObjectId);
    // `merge.approve` is human-only inside checkCapability.
    this.permit(session, 'merge.approve', roomId, targetCard.ownerSponsorId);
    if (merge.status === 'accepted') throw invalid(`merge ${mergeId} is already accepted`);
    if (merge.status === 'rejected') throw invalid(`merge ${mergeId} was rejected`);
    if (merge.candidateRevisionId === null) {
      throw invalid(
        `merge ${mergeId} has no synthesized candidate; run POST /rooms/${roomId}/merges/${mergeId}/synthesize first`,
      );
    }
    const composed = this.repository.revision(merge.candidateRevisionId);
    if (composed === null) {
      throw new Error(`merge ${mergeId} names a missing candidate ${merge.candidateRevisionId}`);
    }
    if (composed.payload.type !== targetCard.type) {
      throw invalid(
        `candidate type ${composed.payload.type} does not match card type ${targetCard.type}`,
      );
    }
    const head = this.repository.headRevision(merge.targetObjectId);
    if (head === null) throw invalid(`card ${merge.targetObjectId} has no revisions`);
    const attempt = this.repository.mergeAttempt(mergeId);
    // The merge's own synthesized candidate (or its last attempt) is this merge's
    // work, not someone else's: it does not supersede the base. Any other head does.
    const superseded =
      head.revisionId !== merge.targetRevisionId && head.revisionId !== attempt.attemptRevisionId;
    if (superseded) {
      throw staleBaseConflict({
        objectId: merge.targetObjectId,
        baseRevisionId: merge.targetRevisionId,
        currentRevisionId: head.revisionId,
      });
    }
    const acceptedBy = requireHuman(session, 'accepting a cherry-pick merge');
    const acceptedAt = now();
    // The accepting human lands the composed candidate, so the revision is theirs;
    // its parent is the synthesized candidate, which keeps the trail intact.
    const candidate = Revision.parse({
      revisionId: newRevisionId(),
      objectId: merge.targetObjectId,
      parentRevisionId: head.revisionId,
      seq: head.seq + 1,
      author: acceptedBy,
      payload: composed.payload,
      createdAt: acceptedAt,
    });
    const accepted = this.repository.transaction(() => {
      this.repository.insertRevision(candidate, roomId);
      this.repository.updateCardContent(merge.targetObjectId, composed.payload, acceptedAt);
      if (attempt.mergeBranchId !== null) {
        // The merge branch carries the accepted revision, so the branch that was
        // compared is also the branch that landed.
        this.repository.updateBranchHead(attempt.mergeBranchId, candidate.revisionId);
      }
      return this.repository.acceptMerge(mergeId, acceptedBy, candidate.revisionId, acceptedAt);
    });
    this.hub.publish(roomId, (seq) => ({ type: 'server.revisionLanded', seq, revision: candidate }));
    this.hub.publish(roomId, (seq) => ({
      type: 'server.cardDelta',
      seq,
      delta: { op: 'upsert', card: this.requireCard(roomId, merge.targetObjectId) },
    }));
    this.publishStaleness(roomId, merge.targetObjectId);
    this.publishSnapshot(roomId);
    return accepted;
  }

  // --- internals ------------------------------------------------------------

  buildSnapshot(room: Room): RoomSnapshot {
    const edges = this.repository.edges(room.id);
    return RoomSnapshot.parse({
      roomId: room.id,
      seq: this.repository.seq(room.id),
      room,
      sponsors: this.repository.sponsorsForRoom(room.id),
      cards: this.repository.cards(room.id),
      revisions: this.repository.revisions(room.id),
      proposals: this.repository.proposals(room.id),
      comments: this.repository.comments(room.id),
      edges,
      stale: evaluateStaleness(edges, this.repository.headsForRoom(room.id), now()),
      decisions: this.repository.decisions(room.id),
      // The loop surface travels in the snapshot: a reconnecting client rebuilds the
      // whole variant tree (directions, parents, deltas, best) from this one payload.
      loops: this.repository.loops(room.id),
      variants: this.repository.variants(room.id),
      trials: this.repository.trials(room.id),
      state: this.buildState(room.id),
    });
  }

  /**
   * Changes with no dedicated v1 event (edges, reviews, decisions, merges) are
   * published as a fresh authoritative snapshot, so a client is never left with a
   * stale view of state it cannot otherwise observe.
   */
  publishSnapshot(roomId: RoomId): RoomSeq {
    return this.hub.publish(roomId, (seq) => ({
      type: 'server.snapshot',
      seq,
      snapshot: this.buildSnapshot(this.requireRoom(roomId)),
    }));
  }

  publishStaleness(roomId: RoomId, sourceObjectId: ObjectId): void {
    const records = evaluateStaleness(
      this.repository.edges(roomId),
      this.repository.headsForRoom(roomId),
      now(),
    );
    for (const record of records) {
      if (record.sourceObjectId !== sourceObjectId) continue;
      this.hub.publish(roomId, (seq) => ({
        type: 'server.cardDelta',
        seq,
        delta: { op: 'stale', record },
      }));
    }
  }

  /**
   * The one place a proposal row is written. Every origin lands through here, so a
   * derived ripple is published exactly like a client-proposed draft and there is no
   * second write path that could skip the broadcast.
   */
  private persistProposal(
    session: Session,
    roomId: RoomId,
    draft: {
      readonly objectId: ObjectId;
      readonly baseRevisionId: RevisionId;
      readonly payload: SharedRevisionPayload;
      readonly origin: ProposalOrigin;
      readonly rowScope?: RowScope;
    },
  ): Proposal {
    const createdAt = now();
    const proposal = Proposal.parse({
      id: newProposalId(),
      roomId,
      objectId: draft.objectId,
      baseRevisionId: draft.baseRevisionId,
      payload: draft.payload,
      author: session.actor,
      origin: draft.origin,
      status: 'open',
      ...(draft.rowScope === undefined ? {} : { rowScope: draft.rowScope }),
      createdAt,
      updatedAt: createdAt,
    });
    this.repository.insertProposal(proposal);
    this.hub.publish(roomId, (seq) => ({ type: 'server.proposalCreated', seq, proposal }));
    return proposal;
  }

  /**
   * One draft through the seam, checked at the boundary: it must be the dependent
   * card's own type and it must actually change that card. A provider that answers
   * with a copy of the head, or with the wrong card shape, is replaced by the
   * deterministic reconciliation rather than persisted as a no-op "ripple".
   */
  private async draftRipple(request: RippleDraftRequest): Promise<SharedRevisionPayload> {
    const drafted = await this.drafter.draft(request);
    if (
      drafted.type === request.dependent.type &&
      !samePayload(drafted, request.dependentHead.payload)
    ) {
      return drafted;
    }
    const fallback = deterministicRipplePayload(request);
    if (samePayload(fallback, request.dependentHead.payload)) {
      throw invalid(
        `no change could be derived for ${request.dependent.id}: the draft equals its head revision`,
      );
    }
    return fallback;
  }

  /** Only a brief or a tasks card can receive what a prototype comment teaches. */
  private canReceiveReverseRipple(roomId: RoomId, objectId: ObjectId): boolean {
    const card = this.repository.card(objectId);
    return (
      card !== null && card.roomId === roomId && (card.type === 'brief' || card.type === 'tasks')
    );
  }

  private validateOrigin(
    roomId: RoomId,
    targetObjectId: ObjectId,
    origin: ProposalOrigin,
  ): void {
    if (origin.kind === 'direct') return;
    const sourceRevision = this.repository.revision(origin.sourceRevisionId);
    if (sourceRevision === null || sourceRevision.objectId !== origin.sourceObjectId) {
      throw invalid(
        `source revision ${origin.sourceRevisionId} does not belong to ${origin.sourceObjectId}`,
      );
    }
    const edge = this.repository.edge(origin.edgeId);
    if (edge === null || edge.roomId !== roomId) {
      throw invalid(`edge ${origin.edgeId} is not in room ${roomId}`);
    }
    // The edge pins the source revision the dependency was built on; a ripple is
    // the response to the source having moved past it, so only the orientation of
    // the edge and the freshness of `sourceRevisionId` are checked.
    if (origin.kind === 'forward-ripple') {
      if (edge.from.objectId !== origin.sourceObjectId || edge.to.objectId !== targetObjectId) {
        throw invalid(
          `edge ${origin.edgeId} does not carry ${origin.sourceObjectId} forward to ${targetObjectId}`,
        );
      }
      return;
    }
    if (edge.to.objectId !== origin.sourceObjectId || edge.from.objectId !== targetObjectId) {
      throw invalid(
        `edge ${origin.edgeId} does not ripple ${origin.sourceObjectId} back to ${targetObjectId}`,
      );
    }
    if (origin.commentId !== null) {
      const comment = this.repository.comment(origin.commentId);
      if (comment === null || comment.roomId !== roomId) {
        throw invalid(`comment ${origin.commentId} is not in room ${roomId}`);
      }
    }
  }

  private validateAnchor(roomId: RoomId, anchor: CommentAnchor): void {
    const card = anchor.objectId === null ? null : this.requireCard(roomId, anchor.objectId);
    if (anchor.selector !== null && anchor.selector !== undefined) {
      if (card === null) {
        throw invalid('anchor selector names an element, but the pin is not on any card');
      }
      if (card.type !== 'prototype') {
        throw invalid(
          `anchor selector names an element of a ${card.type}; only a prototype has DOM elements to anchor to`,
        );
      }
    }
    if (anchor.objectId === null || anchor.revisionId === null) return;
    const revision = this.repository.revision(anchor.revisionId);
    if (revision === null || revision.objectId !== anchor.objectId) {
      throw invalid(`anchor revision ${anchor.revisionId} does not belong to ${anchor.objectId}`);
    }
  }

  private requireRevisionOf(objectId: ObjectId, revisionId: RevisionId): Revision {
    const revision = this.repository.revision(revisionId);
    if (revision === null || revision.objectId !== objectId) {
      throw invalid(`revision ${revisionId} does not belong to ${objectId}`);
    }
    return revision;
  }

  /** A revision that may take part in a compare: it exists and it is that card's. */
  private requireComparableRevision(objectId: ObjectId, revisionId: RevisionId): Revision {
    const revision = this.repository.revision(revisionId);
    if (revision === null) throw notFound(`revision ${revisionId} does not exist`);
    if (revision.objectId !== objectId) {
      throw invalid(`revision ${revisionId} belongs to card ${revision.objectId}, not ${objectId}`);
    }
    return revision;
  }

  /**
   * The proposals an approve or a decline closes. Naming one is explicit and checked
   * (it must be this card's and still open); naming none closes the open proposals
   * drafted on the same base revision, because answering that base answers them.
   */
  private answeredProposals(roomId: RoomId, input: RecordDecisionBody): readonly Proposal[] {
    if (input.kind !== 'approve' && input.kind !== 'decline') return [];
    if (input.proposalId !== undefined) {
      const proposal = this.repository.proposal(input.proposalId);
      if (proposal === null || proposal.roomId !== roomId) {
        throw notFound(`proposal ${input.proposalId} is not in room ${roomId}`);
      }
      if (proposal.objectId !== input.objectId) {
        throw invalid(
          `proposal ${proposal.id} is about card ${proposal.objectId}, not ${input.objectId}`,
        );
      }
      if (proposal.status !== 'open') {
        throw conflict(`proposal ${proposal.id} is already ${proposal.status}`);
      }
      return [proposal];
    }
    return this.repository
      .proposals(roomId)
      .filter(
        (proposal) =>
          proposal.status === 'open' &&
          proposal.objectId === input.objectId &&
          proposal.baseRevisionId === input.baseRevisionId,
      );
  }

  requireRoom(roomId: RoomId): Room {
    const room = this.repository.room(roomId);
    if (room === null) throw notFound(`room ${roomId} does not exist`);
    return room;
  }

  requireCard(roomId: RoomId, objectId: ObjectId): Card {
    const card = this.repository.card(objectId);
    if (card === null || card.roomId !== roomId) {
      throw notFound(`card ${objectId} is not in room ${roomId}`);
    }
    return card;
  }

  /**
   * Ownership is fixed when the room is created, so the owner-only acts share one
   * refusal: a human who is not the owner is told which act they were denied.
   */
  private requireOwner(session: Session, room: Room, act: string): HumanActor {
    const human = requireHuman(session, act);
    if (room.ownerSponsorId !== human.sponsorId) {
      throw forbidden(`only the owner of room ${room.id} can ${act}`);
    }
    return human;
  }

  /**
   * A write intent re-checks that the credential behind the socket still exists, because
   * a socket authenticated once and a revoke lands while it is open. Without this the
   * window between the revoke and the close would still accept writes.
   */
  assertSessionLive(session: Session): void {
    if (session.actor.kind !== 'agent') return;
    const stored = this.repository.agentSession(session.actor.agentSessionId);
    if (stored === null || stored.revokedAt !== null) {
      throw unauthorized(`agent session ${session.actor.agentSessionId} was revoked`);
    }
  }

  permit(
    session: Session,
    action: CapabilityAction,
    roomId: RoomId,
    ownerSponsorId: SponsorId,
  ): Room {
    const room = this.requireRoom(roomId);
    authorize(session, action, { roomId, ownerSponsorId });
    const membership = this.requireMembership(roomId, session.actor.sponsorId);
    requireRoleAllows(session, action, membership.role);
    return room;
  }

  /** Membership is room state: the role a capability check is made against. */
  requireMembership(roomId: RoomId, sponsorId: SponsorId): RoomMembership {
    return requireMembership(this.repository, roomId, sponsorId);
  }

  private mintToken(input: {
    readonly roomId: RoomId;
    readonly sponsorId: SponsorId;
    readonly scopes: readonly Scope[];
    readonly actor: StoredToken['actor'];
    readonly issuedAt: IsoDateTime;
    readonly ttlSeconds: number;
    /** Present only for a share link: the one card the token is bound to. */
    readonly share?: { readonly objectId: ObjectId };
  }): MintedToken {
    const secret = newTokenSecret();
    const token = ScopedToken.parse({
      tokenId: newTokenId(),
      sponsorId: input.sponsorId,
      roomId: input.roomId,
      scopes: [...input.scopes],
      issuedAt: input.issuedAt,
      expiresAt: afterSeconds(input.issuedAt, input.ttlSeconds),
      ...(input.share === undefined ? {} : { share: input.share }),
    });
    return {
      secret,
      secretHash: hashTokenSecret(secret),
      stored: { token, actor: input.actor },
    };
  }
}

/**
 * The stable secondary sort key of an attention entry: two entries of the same kind
 * are ordered by when they appeared, then by their own id, so a client that renders
 * the list in the order it receives is stable across calls.
 */
function attentionKey(entry: AttentionEntry): string {
  switch (entry.kind) {
    case 'review-awaiting-verdict':
      return `${entry.createdAt}|${entry.reviewId}`;
    case 'stale-card':
      return `${entry.detectedAt}|${entry.objectId}`;
    case 'stale-proposal':
      return `${entry.detectedAt}|${entry.proposalId}`;
    case 'proposal-awaiting-human-decision':
      return `${entry.createdAt}|${entry.proposalId}`;
  }
}

/**
 * Structural equality of two payloads, used to refuse a "ripple" that changes
 * nothing. Compared as the stored JSON so a draft and the revision it claims to
 * change are compared by what a client would read.
 */
function samePayload(
  left: SharedRevisionPayload,
  right: SharedRevisionPayload,
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** What a proposal's own draft measures, as the queue reports it. */
type ApprovalChecks =
  | { readonly status: 'passing'; readonly passed: number; readonly total: number }
  | { readonly status: 'none' }
  | {
      readonly status: 'failing';
      readonly passed: number;
      readonly total: number;
      readonly failing: readonly string[];
    };

/** A queue entry before it is ordered: the rank is not part of the answer. */
type ApprovalEntryInput = {
  readonly proposal: Proposal;
  readonly card: Card;
  readonly checks: ApprovalChecks;
  readonly baseIsHead: boolean;
  readonly stale: boolean;
  readonly ready: boolean;
  readonly reason: string;
  readonly rank: number;
};
