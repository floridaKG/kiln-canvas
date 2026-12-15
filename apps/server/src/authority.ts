import {
  AgentSession,
  Branch,
  CausalEdge,
  CherryPickRequest,
  Decision,
  PinComment,
  Proposal,
  ReviewRequest,
  Revision,
  Room,
  RoomMembership,
  RoomSnapshot,
  ScopedToken,
  Sponsor,
  evaluateStaleness,
  type CapabilityAction,
  type Card,
  type CommentAnchor,
  type DecisionKind,
  type IsoDateTime,
  type MergeRequestId,
  type ObjectId,
  type ProposalOrigin,
  type ReviewId,
  type RevisionId,
  type RoomId,
  type RoomSeq,
  type Scope,
  type SponsorId,
} from '@kiln/protocol';
import {
  authorize,
  hashTokenSecret,
  requireHuman,
  requireMembership,
  type Session,
} from './auth.ts';
import { afterSeconds, now } from './clock.ts';
import { forbidden, invalid, notFound, staleBaseConflict } from './errors.ts';
import {
  newAgentSessionId,
  newBranchId,
  newCommentId,
  newDecisionId,
  newEdgeId,
  newMergeRequestId,
  newObjectId,
  newProposalId,
  newReviewId,
  newRevisionId,
  newRoomId,
  newSponsorId,
  newTokenId,
  newTokenSecret,
} from './ids.ts';
import type { RoomHub } from './realtime/hub.ts';
import {
  DEFAULT_ROOM_SETTINGS,
  type AddMemberBody,
  type AddedMemberResponse,
  type CreateBranchBody,
  type CreateCardBody,
  type CreateEdgeBody,
  type CreateMergeBody,
  type CreateProposalBody,
  type CreateRoomBody,
  type CreatedRoomResponse,
  type IssuedTokenResponse,
  type IssueTokenBody,
  type LandRevisionBody,
  type PinCommentBody,
  type RecordDecisionBody,
  type RecordReviewVerdictBody,
  type RequestReviewBody,
  type RoomHistoryResponse,
  type UpdateCardBody,
} from './schemas.ts';
import type { CardPlacement, Repository } from './store/repository.ts';
import { assembleCard, type StoredToken } from './store/rows.ts';

const TOKEN_TTL_SECONDS = 12 * 60 * 60;

const HUMAN_SCOPES: readonly Scope[] = [
  'room:read',
  'object:read',
  'object:write',
  'revision:propose',
  'review:request',
  'revision:approve',
  'revision:decline',
  'revision:restore',
  'merge:approve',
];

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

  constructor(repository: Repository, hub: RoomHub) {
    this.repository = repository;
    this.hub = hub;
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
      scopes: HUMAN_SCOPES,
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
    const human = requireHuman(session, 'adding a room member');
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
    if (room.ownerSponsorId !== human.sponsorId) {
      throw forbidden(`only the owner of room ${roomId} can add members`);
    }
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
      scopes: HUMAN_SCOPES,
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
   * session for them, and can never carry a scope past the human-only guard.
   */
  issueAgentToken(session: Session, roomId: RoomId, input: IssueTokenBody): IssuedTokenResponse {
    const room = this.requireRoom(roomId);
    const human = requireHuman(session, 'issuing an agent token');
    this.permit(session, 'room.read', roomId, room.ownerSponsorId);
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
    this.permit(session, 'revision.propose', roomId, card.ownerSponsorId);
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
    const createdAt = now();
    const proposal = Proposal.parse({
      id: newProposalId(),
      roomId,
      objectId: draft.objectId,
      baseRevisionId: draft.baseRevisionId,
      payload: draft.payload,
      author: session.actor,
      origin: input.origin,
      status: 'open',
      createdAt,
      updatedAt: createdAt,
    });
    this.repository.insertProposal(proposal);
    this.hub.publish(roomId, (seq) => ({ type: 'server.proposalCreated', seq, proposal }));
    return proposal;
  }

  // --- pin comments ---------------------------------------------------------

  pinComment(session: Session, roomId: RoomId, input: PinCommentBody): PinComment {
    this.permit(session, 'revision.propose', roomId, session.actor.sponsorId);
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
      createdAt,
    });
    const restored: Revision | null = this.repository.transaction(() => {
      this.repository.insertDecision(decision, roomId);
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
    });
  }

  /**
   * Changes with no dedicated v1 event (edges, reviews, decisions, merges) are
   * published as a fresh authoritative snapshot, so a client is never left with a
   * stale view of state it cannot otherwise observe.
   */
  publishSnapshot(roomId: RoomId): void {
    this.hub.publish(roomId, (seq) => ({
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

  private validateOrigin(roomId: RoomId, targetObjectId: ObjectId, origin: ProposalOrigin): void {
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
    if (anchor.objectId !== null) this.requireCard(roomId, anchor.objectId);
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

  permit(
    session: Session,
    action: CapabilityAction,
    roomId: RoomId,
    ownerSponsorId: SponsorId,
  ): Room {
    const room = this.requireRoom(roomId);
    authorize(session, action, { roomId, ownerSponsorId });
    requireMembership(this.repository, roomId, session.actor.sponsorId);
    return room;
  }

  private mintToken(input: {
    readonly roomId: RoomId;
    readonly sponsorId: SponsorId;
    readonly scopes: readonly Scope[];
    readonly actor: StoredToken['actor'];
    readonly issuedAt: IsoDateTime;
    readonly ttlSeconds: number;
  }): MintedToken {
    const secret = newTokenSecret();
    const token = ScopedToken.parse({
      tokenId: newTokenId(),
      sponsorId: input.sponsorId,
      roomId: input.roomId,
      scopes: [...input.scopes],
      issuedAt: input.issuedAt,
      expiresAt: afterSeconds(input.issuedAt, input.ttlSeconds),
    });
    return {
      secret,
      secretHash: hashTokenSecret(secret),
      stored: { token, actor: input.actor },
    };
  }
}
