import {
  AgentSessionId,
  LoopId,
  ObjectId,
  RevisionId,
  ActorIdentity,
  JsonValue,
  RebaseId,
  RoomMembership,
  StateEntry,
  SharedRevisionPayload,
  type AgentSession,
  type AutoresearchLoop,
  type Branch,
  type BranchId,
  type Card,
  type CardContent,
  type CausalEdge,
  type CherryPickRequest,
  type CheckRun,
  type CheckSuite,
  type CommentId,
  type Decision,
  type EdgeId,
  type HumanActor,
  type IsoDateTime,
  type MergeRequestId,
  type PinComment,
  type Proposal,
  type ProposalId,
  type ProposalStatus,
  type PrototypeSource,
  type ReviewFinding,
  type ReviewId,
  type ReviewRequest,
  type ReviewVerdict,
  type Revision,
  type Room,
  RoomId,
  RunId,
  type Sponsor,
  type SponsorId,
  type SuiteId,
  type Trial,
  type Variant,
  VariantId,
} from '@kiln/protocol';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import type { RoomProvider } from '../generation/room-provider.ts';
import { COLUMN_MIGRATIONS, SCHEMA_SQL } from './schema.ts';
import {
  branchFrom,
  cardFrom,
  checkRunFrom,
  checkSuiteFrom,
  commentFrom,
  decisionFrom,
  edgeFrom,
  loopFrom,
  mergeAttemptFrom,
  mergeFrom,
  numeric,
  optionalNumeric,
  optionalText,
  column,
  proposalFrom,
  proposalRebaseFrom,
  stateEntryFrom,
  reviewFrom,
  revisionFrom,
  roomFrom,
  roomProviderFrom,
  inviteFrom,
  agentSessionFrom,
  sponsorFrom,
  storedTokenFrom,
  text,
  trialFrom,
  variantFrom,
  delegateFrom,
  variantSourceFrom,
  type MergeAttemptRow,
  type Row,
  type StoredAgentSession,
  type StoredDelegate,
  type StoredInvite,
  type StoredProposalRebase,
  type StoredScreenshot,
  type StoredToken,
} from './rows.ts';

export type CardPlacement = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly zIndex: number;
};

function cardContent(card: Card): CardContent {
  switch (card.type) {
    case 'brief':
      return {
        type: card.type,
        title: card.title,
        bodyMarkdown: card.bodyMarkdown,
        goals: card.goals,
        constraints: card.constraints,
        openQuestions: card.openQuestions,
      };
    case 'prototype':
      return {
        type: card.type,
        title: card.title,
        source: card.source,
        viewport: card.viewport,
        checkBar: card.checkBar,
      };
    case 'tasks':
      return { type: card.type, title: card.title, rows: card.rows };
  }
}

/**
 * The only database access in the server. Each SQL string is prepared once and
 * reused, and every read is mapped through the protocol parsers in `rows.ts`, so
 * callers above this layer never see a raw row.
 */
export class Repository {
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();

  constructor(databasePath: string) {
    this.db = new DatabaseSync(databasePath);
    this.db.exec(SCHEMA_SQL);
    this.applyColumnMigrations();
  }

  /**
   * Adds the columns a database created by an earlier build is missing. Runs after
   * the `IF NOT EXISTS` schema, so a fresh file already has them and this is a
   * no-op, while an older file is upgraded in place without losing a row.
   */
  private applyColumnMigrations(): void {
    for (const migration of COLUMN_MIGRATIONS) {
      const columns = this.select(`PRAGMA table_info(${migration.table})`);
      if (columns.some((row) => text(row, 'name') === migration.column)) continue;
      this.run(
        `ALTER TABLE ${migration.table} ADD COLUMN ${migration.column} ${migration.definition}`,
      );
    }
  }

  close(): void {
    this.db.close();
  }

  private statement(sql: string): StatementSync {
    const cached = this.statements.get(sql);
    if (cached !== undefined) return cached;
    const prepared = this.db.prepare(sql);
    this.statements.set(sql, prepared);
    return prepared;
  }

  private run(sql: string, ...parameters: SQLInputValue[]): void {
    this.statement(sql).run(...parameters);
  }

  private select(sql: string, ...parameters: SQLInputValue[]): Row[] {
    return this.statement(sql).all(...parameters);
  }

  private selectOne(sql: string, ...parameters: SQLInputValue[]): Row | null {
    const row = this.statement(sql).get(...parameters);
    return row === undefined ? null : row;
  }

  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // --- sponsors, rooms, membership -------------------------------------------

  insertSponsor(sponsor: Sponsor): void {
    this.run(
      'INSERT INTO sponsors (id, display_name, color, badge) VALUES (?, ?, ?, ?)',
      sponsor.id,
      sponsor.displayName,
      sponsor.color,
      sponsor.badge,
    );
  }

  sponsor(sponsorId: SponsorId): Sponsor | null {
    const row = this.selectOne(
      'SELECT id, display_name, color, badge FROM sponsors WHERE id = ?',
      sponsorId,
    );
    return row === null ? null : sponsorFrom(row);
  }

  insertRoom(room: Room): void {
    this.run(
      `INSERT INTO rooms (id, name, owner_sponsor_id, privacy_mode, settings_json, created_at, seq)
       VALUES (?, ?, ?, ?, ?, ?, 0)`,
      room.id,
      room.name,
      room.ownerSponsorId,
      room.privacyMode,
      JSON.stringify(room.settings),
      room.createdAt,
    );
  }

  room(roomId: RoomId): Room | null {
    const row = this.selectOne(
      `SELECT id, name, owner_sponsor_id, privacy_mode, settings_json, created_at
       FROM rooms WHERE id = ?`,
      roomId,
    );
    if (row === null) return null;
    const members = this.select(
      'SELECT sponsor_id FROM room_members WHERE room_id = ? ORDER BY joined_at, sponsor_id',
      roomId,
    );
    return roomFrom(
      row,
      members.map((member) => text(member, 'sponsor_id')),
    );
  }

  insertMember(membership: RoomMembership): void {
    this.run(
      'INSERT INTO room_members (room_id, sponsor_id, role, joined_at) VALUES (?, ?, ?, ?)',
      membership.roomId,
      membership.sponsorId,
      membership.role,
      membership.joinedAt,
    );
  }

  membership(roomId: RoomId, sponsorId: SponsorId): RoomMembership | null {
    const row = this.selectOne(
      'SELECT room_id, sponsor_id, role, joined_at FROM room_members WHERE room_id = ? AND sponsor_id = ?',
      roomId,
      sponsorId,
    );
    if (row === null) return null;
    return RoomMembership.parse({
      roomId: text(row, 'room_id'),
      sponsorId: text(row, 'sponsor_id'),
      role: text(row, 'role'),
      joinedAt: text(row, 'joined_at'),
    });
  }

  sponsorsForRoom(roomId: RoomId): Sponsor[] {
    return this.select(
      `SELECT s.id, s.display_name, s.color, s.badge
       FROM sponsors s JOIN room_members m ON m.sponsor_id = s.id
       WHERE m.room_id = ?
       ORDER BY m.joined_at, s.id`,
      roomId,
    ).map(sponsorFrom);
  }

  // --- tokens and the room sequence -----------------------------------------

  insertToken(secretHash: string, stored: StoredToken): void {
    const agentSessionId = stored.actor.kind === 'agent' ? stored.actor.agentSessionId : null;
    this.run(
      `INSERT INTO tokens (token_hash, token_id, sponsor_id, room_id, scopes_json, actor_kind,
                           agent_session_id, issued_at, expires_at, share_object_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      secretHash,
      stored.token.tokenId,
      stored.token.sponsorId,
      stored.token.roomId,
      JSON.stringify(stored.token.scopes),
      stored.actor.kind,
      agentSessionId,
      stored.token.issuedAt,
      stored.token.expiresAt,
      stored.token.share?.objectId ?? null,
    );
  }

  tokenByHash(secretHash: string): StoredToken | null {
    const row = this.selectOne(
      `SELECT token_id, sponsor_id, room_id, scopes_json, actor_kind, agent_session_id,
              issued_at, expires_at, share_object_id
       FROM tokens WHERE token_hash = ?`,
      secretHash,
    );
    return row === null ? null : storedTokenFrom(row);
  }

  /** A share link is revoked by its token id, which the mint answered once. */
  tokenById(tokenId: string): StoredToken | null {
    const row = this.selectOne(
      `SELECT token_id, sponsor_id, room_id, scopes_json, actor_kind, agent_session_id,
              issued_at, expires_at, share_object_id
       FROM tokens WHERE token_id = ?`,
      tokenId,
    );
    return row === null ? null : storedTokenFrom(row);
  }

  /** Revocation deletes the row, so the next call with that bearer is a plain 401. */
  deleteTokenById(tokenId: string): number {
    const removed = this.statement('DELETE FROM tokens WHERE token_id = ?').run(tokenId);
    return Number(removed.changes);
  }

  seq(roomId: RoomId): number {
    const row = this.selectOne('SELECT seq FROM rooms WHERE id = ?', roomId);
    if (row === null) throw new Error(`room ${roomId} does not exist`);
    return numeric(row, 'seq');
  }

  /** Room-wide event counter: one increment per broadcast event. */
  bumpSeq(roomId: RoomId): number {
    this.run('UPDATE rooms SET seq = seq + 1 WHERE id = ?', roomId);
    return this.seq(roomId);
  }

  insertAgentSession(session: AgentSession): void {
    this.run(
      `INSERT INTO agent_sessions (id, room_id, sponsor_id, agent_label, started_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, NULL)`,
      session.id,
      session.roomId,
      session.sponsorId,
      session.agentLabel,
      session.startedAt,
    );
  }

  agentSessions(roomId: RoomId): StoredAgentSession[] {
    return this.select(
      `SELECT id, room_id, sponsor_id, agent_label, started_at, revoked_at
       FROM agent_sessions WHERE room_id = ? ORDER BY started_at, id`,
      roomId,
    ).map(agentSessionFrom);
  }

  agentSession(agentSessionId: AgentSessionId): StoredAgentSession | null {
    const row = this.selectOne(
      `SELECT id, room_id, sponsor_id, agent_label, started_at, revoked_at
       FROM agent_sessions WHERE id = ?`,
      agentSessionId,
    );
    return row === null ? null : agentSessionFrom(row);
  }

  tokensForAgentSession(agentSessionId: AgentSessionId): StoredToken[] {
    return this.select(
      `SELECT token_id, sponsor_id, room_id, scopes_json, actor_kind, agent_session_id,
              issued_at, expires_at, share_object_id
       FROM tokens WHERE agent_session_id = ?`,
      agentSessionId,
    ).map(storedTokenFrom);
  }

  /**
   * Deletes every live token the session holds and records the revoke. The delete is
   * what makes the bearer unknown, so the next request is a 401 rather than a 403: the
   * credential stops existing instead of merely losing a permission.
   */
  revokeAgentSession(agentSessionId: AgentSessionId, revokedAt: IsoDateTime): number {
    const removed = this.statement('DELETE FROM tokens WHERE agent_session_id = ?').run(
      agentSessionId,
    );
    this.run(
      'UPDATE agent_sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
      revokedAt,
      agentSessionId,
    );
    return Number(removed.changes);
  }

  // --- invites --------------------------------------------------------------

  insertInvite(invite: StoredInvite): void {
    this.run(
      `INSERT INTO invites (code, room_id, role, created_by, created_at, expires_at, used_at,
                            used_by, max_uses, uses)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, 0)`,
      invite.code,
      invite.roomId,
      invite.role,
      invite.createdBy,
      invite.createdAt,
      invite.expiresAt,
      invite.maxUses,
    );
  }

  invite(code: string): StoredInvite | null {
    const row = this.selectOne(
      `SELECT code, room_id, role, created_by, created_at, expires_at, used_at, used_by,
              revoked_at, max_uses, uses
       FROM invites WHERE code = ?`,
      code,
    );
    return row === null ? null : inviteFrom(row);
  }

  /** The owner's kill switch: a leaked code stops being redeemable. */
  revokeInvite(code: string, revokedAt: IsoDateTime): boolean {
    const result = this.statement(
      'UPDATE invites SET revoked_at = ? WHERE code = ? AND revoked_at IS NULL',
    ).run(revokedAt, code);
    return Number(result.changes) === 1;
  }

  /**
   * One redemption. The count is what a multi-use code spends, and `used_at`/`used_by`
   * keep the first redemption only, so a partly used code still names who joined first.
   * Whether this redemption is allowed at all is decided inside the caller's
   * `BEGIN IMMEDIATE` transaction (`effectiveInviteUses`), which is what serializes
   * racing joins.
   */
  redeemInvite(code: string, usedAt: IsoDateTime, usedBy: SponsorId): void {
    this.run(
      `UPDATE invites
          SET uses = uses + 1,
              used_at = COALESCE(used_at, ?),
              used_by = COALESCE(used_by, ?)
        WHERE code = ?`,
      usedAt,
      usedBy,
      code,
    );
  }

  /**
   * Every link the room ever minted, newest first, so the owner can see how much of each
   * is left instead of remembering a code's state in a file somewhere.
   */
  invitesForRoom(roomId: RoomId): StoredInvite[] {
    return this.select(
      `SELECT code, room_id, role, created_by, created_at, expires_at, used_at, used_by,
              revoked_at, max_uses, uses
       FROM invites WHERE room_id = ? ORDER BY created_at DESC, code`,
      roomId,
    ).map(inviteFrom);
  }

  // --- cards ----------------------------------------------------------------

  insertCard(card: Card): void {
    this.run(
      `INSERT INTO cards (id, room_id, owner_sponsor_id, card_type, content_json, x, y, width,
                          height, z_index, last_check_run_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      card.id,
      card.roomId,
      card.ownerSponsorId,
      card.type,
      JSON.stringify(cardContent(card)),
      card.x,
      card.y,
      card.width,
      card.height,
      card.zIndex,
      card.type === 'prototype' ? card.lastCheckRunId : null,
      card.createdAt,
      card.updatedAt,
    );
  }

  card(objectId: ObjectId): Card | null {
    const row = this.selectOne('SELECT * FROM cards WHERE id = ?', objectId);
    return row === null ? null : cardFrom(row);
  }

  cards(roomId: RoomId): Card[] {
    return this.select('SELECT * FROM cards WHERE room_id = ? ORDER BY created_at, id', roomId).map(
      cardFrom,
    );
  }

  updateCardPlacement(
    objectId: ObjectId,
    placement: CardPlacement,
    updatedAt: IsoDateTime,
  ): Card {
    this.run(
      `UPDATE cards SET x = ?, y = ?, width = ?, height = ?, z_index = ?, updated_at = ?
       WHERE id = ?`,
      placement.x,
      placement.y,
      placement.width,
      placement.height,
      placement.zIndex,
      updatedAt,
      objectId,
    );
    return this.requireCard(objectId);
  }

  updateCardContent(objectId: ObjectId, content: CardContent, updatedAt: IsoDateTime): Card {
    this.run(
      'UPDATE cards SET content_json = ?, updated_at = ? WHERE id = ?',
      JSON.stringify(content),
      updatedAt,
      objectId,
    );
    return this.requireCard(objectId);
  }

  private requireCard(objectId: ObjectId): Card {
    const card = this.card(objectId);
    if (card === null) throw new Error(`card ${objectId} vanished during an update`);
    return card;
  }

  // --- revisions ------------------------------------------------------------

  insertRevision(revision: Revision, roomId: RoomId): void {
    this.run(
      `INSERT INTO revisions (revision_id, room_id, object_id, parent_revision_id, seq,
                              author_json, payload_json, source_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      revision.revisionId,
      roomId,
      revision.objectId,
      revision.parentRevisionId,
      revision.seq,
      JSON.stringify(revision.author),
      JSON.stringify(revision.payload),
      revision.source === undefined ? null : JSON.stringify(revision.source),
      revision.createdAt,
    );
  }

  revision(revisionId: RevisionId): Revision | null {
    const row = this.selectOne('SELECT * FROM revisions WHERE revision_id = ?', revisionId);
    return row === null ? null : revisionFrom(row);
  }

  revisions(roomId: RoomId): Revision[] {
    return this.select(
      'SELECT * FROM revisions WHERE room_id = ? ORDER BY object_id, seq',
      roomId,
    ).map(revisionFrom);
  }

  revisionsForObject(objectId: ObjectId): Revision[] {
    return this.select('SELECT * FROM revisions WHERE object_id = ? ORDER BY seq', objectId).map(
      revisionFrom,
    );
  }

  headRevision(objectId: ObjectId): Revision | null {
    const row = this.selectOne(
      'SELECT * FROM revisions WHERE object_id = ? ORDER BY seq DESC LIMIT 1',
      objectId,
    );
    return row === null ? null : revisionFrom(row);
  }

  /** Head revision per card, the input `evaluateStaleness` needs. */
  headsForRoom(roomId: RoomId): Map<ObjectId, RevisionId> {
    const heads = new Map<ObjectId, RevisionId>();
    const rows = this.select(
      'SELECT object_id, revision_id, MAX(seq) FROM revisions WHERE room_id = ? GROUP BY object_id',
      roomId,
    );
    for (const row of rows) {
      heads.set(ObjectId.parse(text(row, 'object_id')), RevisionId.parse(text(row, 'revision_id')));
    }
    return heads;
  }

  // --- edges ----------------------------------------------------------------

  insertEdge(edge: CausalEdge): void {
    this.run(
      `INSERT INTO edges (id, room_id, relation, from_json, to_json, rationale, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      edge.id,
      edge.roomId,
      edge.relation,
      JSON.stringify(edge.from),
      JSON.stringify(edge.to),
      edge.rationale ?? null,
      edge.createdAt,
    );
  }

  edge(edgeId: EdgeId): CausalEdge | null {
    const row = this.selectOne('SELECT * FROM edges WHERE id = ?', edgeId);
    return row === null ? null : edgeFrom(row);
  }

  edges(roomId: RoomId): CausalEdge[] {
    return this.select('SELECT * FROM edges WHERE room_id = ? ORDER BY created_at, id', roomId).map(
      edgeFrom,
    );
  }

  // --- proposals ------------------------------------------------------------

  insertProposal(proposal: Proposal): void {
    this.run(
      `INSERT INTO proposals (id, room_id, object_id, base_revision_id, payload_json, author_json,
                              origin_json, status, row_scope_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      proposal.id,
      proposal.roomId,
      proposal.objectId,
      proposal.baseRevisionId,
      JSON.stringify(proposal.payload),
      JSON.stringify(proposal.author),
      JSON.stringify(proposal.origin),
      proposal.status,
      proposal.rowScope === undefined ? null : JSON.stringify(proposal.rowScope),
      proposal.createdAt,
      proposal.updatedAt,
    );
  }

  proposals(roomId: RoomId): Proposal[] {
    return this.select(
      'SELECT * FROM proposals WHERE room_id = ? ORDER BY created_at, id',
      roomId,
    ).map(proposalFrom);
  }

  proposal(proposalId: ProposalId): Proposal | null {
    const row = this.selectOne('SELECT * FROM proposals WHERE id = ?', proposalId);
    return row === null ? null : proposalFrom(row);
  }

  /**
   * A decision closes the proposal it answered. The payload is never rewritten: the
   * row keeps the draft that was reviewed, and only its lifecycle moves.
   */
  updateProposalStatus(
    proposalId: ProposalId,
    status: ProposalStatus,
    updatedAt: IsoDateTime,
  ): Proposal {
    this.run(
      'UPDATE proposals SET status = ?, updated_at = ? WHERE id = ?',
      status,
      updatedAt,
      proposalId,
    );
    const proposal = this.proposal(proposalId);
    if (proposal === null) throw new Error(`proposal ${proposalId} vanished during an update`);
    return proposal;
  }

  /**
   * A re-base rewrites the draft's base and payload and nothing else: the id, the
   * author, the origin and the creation time stay, because it is the same proposal.
   */
  updateProposalRebase(
    proposalId: ProposalId,
    baseRevisionId: RevisionId,
    payload: SharedRevisionPayload,
    updatedAt: IsoDateTime,
  ): Proposal {
    this.run(
      'UPDATE proposals SET base_revision_id = ?, payload_json = ?, updated_at = ? WHERE id = ?',
      baseRevisionId,
      JSON.stringify(payload),
      updatedAt,
      proposalId,
    );
    const proposal = this.proposal(proposalId);
    if (proposal === null) throw new Error(`proposal ${proposalId} vanished during a re-base`);
    return proposal;
  }

  // --- proposal re-bases ----------------------------------------------------

  insertProposalRebase(rebase: StoredProposalRebase): void {
    this.run(
      `INSERT INTO proposal_rebases (id, room_id, proposal_id, object_id, from_base_id,
                                     from_payload_json, to_base_id, payload_json, run_id, seq,
                                     created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      rebase.id,
      rebase.roomId,
      rebase.proposalId,
      rebase.objectId,
      rebase.fromBaseRevisionId,
      JSON.stringify(rebase.fromPayload),
      rebase.toBaseRevisionId,
      JSON.stringify(rebase.payload),
      rebase.runId,
      rebase.createdAt,
    );
  }

  /** Stamps the broadcast sequence once the publish has assigned it. */
  markProposalRebaseSeq(rebaseId: RebaseId, seq: number): void {
    this.run('UPDATE proposal_rebases SET seq = ? WHERE id = ?', seq, rebaseId);
  }

  /** Every re-base in the room, oldest first: the replay index for proposal content. */
  proposalRebases(roomId: RoomId): StoredProposalRebase[] {
    return this.select(
      'SELECT * FROM proposal_rebases WHERE room_id = ? ORDER BY created_at, id',
      roomId,
    ).map(proposalRebaseFrom);
  }

  /** The newest suite pinned for an object, which a re-base re-runs its checks against. */
  latestSuiteForObject(objectId: ObjectId): CheckSuite | null {
    const row = this.selectOne(
      'SELECT * FROM check_suites WHERE object_id = ? ORDER BY created_at DESC, id DESC LIMIT 1',
      objectId,
    );
    return row === null ? null : checkSuiteFrom(row);
  }

  // --- pin comments ---------------------------------------------------------

  insertComment(comment: PinComment): void {
    this.run(
      `INSERT INTO comments (id, room_id, anchor_json, author_json, body, parent_comment_id,
                             resolved, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      comment.id,
      comment.roomId,
      JSON.stringify(comment.anchor),
      JSON.stringify(comment.author),
      comment.body,
      comment.parentCommentId,
      comment.resolved ? 1 : 0,
      comment.createdAt,
      comment.updatedAt,
    );
  }

  comment(commentId: CommentId): PinComment | null {
    const row = this.selectOne('SELECT * FROM comments WHERE id = ?', commentId);
    return row === null ? null : commentFrom(row);
  }

  comments(roomId: RoomId): PinComment[] {
    return this.select(
      'SELECT * FROM comments WHERE room_id = ? ORDER BY created_at, id',
      roomId,
    ).map(commentFrom);
  }

  // --- reviews --------------------------------------------------------------

  insertReview(review: ReviewRequest): void {
    this.run(
      `INSERT INTO reviews (id, room_id, object_id, revision_id, requested_by_json,
                            reviewer_sponsor_id, verdict, findings_json, created_at, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      review.id,
      review.roomId,
      review.objectId,
      review.revisionId,
      JSON.stringify(review.requestedBy),
      review.reviewerSponsorId,
      review.verdict,
      JSON.stringify(review.findings),
      review.createdAt,
      review.decidedAt,
    );
  }

  reviews(roomId: RoomId): ReviewRequest[] {
    return this.select(
      'SELECT * FROM reviews WHERE room_id = ? ORDER BY created_at, id',
      roomId,
    ).map(reviewFrom);
  }

  review(reviewId: ReviewId): ReviewRequest | null {
    const row = this.selectOne('SELECT * FROM reviews WHERE id = ?', reviewId);
    return row === null ? null : reviewFrom(row);
  }

  recordReviewVerdict(
    reviewId: ReviewId,
    verdict: ReviewVerdict,
    findings: readonly ReviewFinding[],
    decidedAt: IsoDateTime | null,
  ): ReviewRequest {
    this.run(
      'UPDATE reviews SET verdict = ?, findings_json = ?, decided_at = ? WHERE id = ?',
      verdict,
      JSON.stringify(findings),
      decidedAt,
      reviewId,
    );
    const review = this.review(reviewId);
    if (review === null) throw new Error(`review ${reviewId} vanished during an update`);
    return review;
  }

  // --- decisions ------------------------------------------------------------

  /** One row per hand-over; the newest row is the current delegate. */
  insertDelegate(input: {
    readonly id: string;
    readonly roomId: RoomId;
    readonly objectId: ObjectId;
    readonly sponsorId: SponsorId | null;
    readonly setBy: ActorIdentity;
    readonly createdAt: IsoDateTime;
  }): void {
    this.run(
      `INSERT INTO card_delegates (id, room_id, object_id, sponsor_id, set_by_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      input.id,
      input.roomId,
      input.objectId,
      input.sponsorId,
      JSON.stringify(input.setBy),
      input.createdAt,
    );
  }

  /** The delegate in force for a card: the newest row, null when it was cleared. */
  delegateFor(objectId: ObjectId): StoredDelegate | null {
    const row = this.selectOne(
      `SELECT object_id, sponsor_id, set_by_json, created_at FROM card_delegates
       WHERE object_id = ? ORDER BY created_at DESC, id DESC LIMIT 1`,
      objectId,
    );
    return row === null ? null : delegateFrom(row);
  }

  /** The whole hand-over log for a room, oldest first: what an audit reads. */
  delegates(roomId: RoomId): StoredDelegate[] {
    return this.select(
      `SELECT object_id, sponsor_id, set_by_json, created_at FROM card_delegates
       WHERE room_id = ? ORDER BY created_at, id`,
      roomId,
    ).map(delegateFrom);
  }

  insertDecision(decision: Decision, roomId: RoomId): void {
    this.run(
      `INSERT INTO decisions (id, room_id, object_id, revision_id, base_revision_id, kind,
                              decided_by_json, rationale, origin, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      decision.id,
      roomId,
      decision.objectId,
      decision.revisionId,
      decision.baseRevisionId,
      decision.kind,
      JSON.stringify(decision.decidedBy),
      decision.rationale,
      decision.origin ?? null,
      decision.createdAt,
    );
  }

  decisions(roomId: RoomId): Decision[] {
    return this.select(
      'SELECT * FROM decisions WHERE room_id = ? ORDER BY created_at, id',
      roomId,
    ).map(decisionFrom);
  }

  // --- branches -------------------------------------------------------------

  insertBranch(branch: Branch): void {
    this.run(
      `INSERT INTO branches (id, room_id, object_id, name, parent_revision_id, head_revision_id,
                             created_by_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      branch.id,
      branch.roomId,
      branch.objectId,
      branch.name,
      branch.parentRevisionId,
      branch.headRevisionId,
      JSON.stringify(branch.createdBy),
      branch.createdAt,
    );
  }

  branch(branchId: BranchId): Branch | null {
    const row = this.selectOne('SELECT * FROM branches WHERE id = ?', branchId);
    return row === null ? null : branchFrom(row);
  }

  branches(roomId: RoomId): Branch[] {
    return this.select(
      'SELECT * FROM branches WHERE room_id = ? ORDER BY created_at, id',
      roomId,
    ).map(branchFrom);
  }

  branchesForObject(objectId: ObjectId): Branch[] {
    return this.select('SELECT * FROM branches WHERE object_id = ? ORDER BY created_at, id', objectId).map(
      branchFrom,
    );
  }

  updateBranchHead(branchId: BranchId, headRevisionId: RevisionId): void {
    this.run('UPDATE branches SET head_revision_id = ? WHERE id = ?', headRevisionId, branchId);
  }

  // --- check suites and runs ------------------------------------------------

  insertCheckSuite(suite: CheckSuite): void {
    this.run(
      `INSERT INTO check_suites (id, room_id, object_id, name, checks_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      suite.id,
      suite.roomId,
      suite.objectId,
      suite.name,
      JSON.stringify(suite.checks),
      suite.createdAt,
    );
  }

  checkSuite(suiteId: SuiteId): CheckSuite | null {
    const row = this.selectOne('SELECT * FROM check_suites WHERE id = ?', suiteId);
    return row === null ? null : checkSuiteFrom(row);
  }

  insertCheckRun(run: CheckRun): void {
    this.run(
      `INSERT INTO check_runs (id, suite_id, room_id, object_id, revision_id, status,
                               results_json, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      run.id,
      run.suiteId,
      run.roomId,
      run.objectId,
      run.revisionId,
      run.status,
      JSON.stringify(run.results),
      run.startedAt,
      run.finishedAt,
    );
  }

  checkRuns(roomId: RoomId): CheckRun[] {
    return this.select(
      'SELECT * FROM check_runs WHERE room_id = ? ORDER BY started_at, id',
      roomId,
    ).map(checkRunFrom);
  }

  // --- autoresearch loops, variants and trials ------------------------------

  insertLoop(loop: AutoresearchLoop): void {
    this.run(
      `INSERT INTO loops (id, room_id, object_id, suite_id, metric_name, direction,
                          iteration_budget, iterations_used, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      loop.id,
      loop.roomId,
      loop.objectId,
      loop.suiteId,
      loop.metricName,
      loop.direction,
      loop.iterationBudget,
      loop.iterationsUsed,
      loop.status,
      loop.createdAt,
    );
  }

  loop(loopId: LoopId): AutoresearchLoop | null {
    const row = this.selectOne('SELECT * FROM loops WHERE id = ?', loopId);
    return row === null ? null : loopFrom(row);
  }

  loops(roomId: RoomId): AutoresearchLoop[] {
    return this.select('SELECT * FROM loops WHERE room_id = ? ORDER BY created_at, id', roomId).map(
      loopFrom,
    );
  }

  updateLoopProgress(
    loopId: LoopId,
    iterationsUsed: number,
    status: AutoresearchLoop['status'],
  ): AutoresearchLoop {
    this.run(
      'UPDATE loops SET iterations_used = ?, status = ? WHERE id = ?',
      iterationsUsed,
      status,
      loopId,
    );
    const loop = this.loop(loopId);
    if (loop === null) throw new Error(`loop ${loopId} vanished during an update`);
    return loop;
  }

  updateLoopBest(loopId: LoopId, bestScore: number | null, bestVariantId: VariantId | null): void {
    this.run(
      'UPDATE loops SET best_score = ?, best_variant_id = ? WHERE id = ?',
      bestScore,
      bestVariantId,
      loopId,
    );
  }

  insertVariant(variant: Variant): void {
    this.run(
      `INSERT INTO variants (id, loop_id, branch_id, label, params_json, revision_id,
                             parent_variant_id, rationale, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      variant.id,
      variant.loopId,
      variant.branchId,
      variant.label,
      JSON.stringify(variant.params),
      variant.revisionId,
      variant.parentVariantId,
      variant.direction.rationale,
      variant.createdAt,
    );
  }

  variant(variantId: VariantId): Variant | null {
    const row = this.selectOne('SELECT * FROM variants WHERE id = ?', variantId);
    return row === null ? null : variantFrom(row);
  }

  variants(roomId: RoomId): Variant[] {
    return this.select(
      `SELECT v.* FROM variants v JOIN loops l ON l.id = v.loop_id
       WHERE l.room_id = ? ORDER BY v.created_at, v.id`,
      roomId,
    ).map(variantFrom);
  }

  variantsForLoop(loopId: LoopId): Variant[] {
    return this.select('SELECT * FROM variants WHERE loop_id = ? ORDER BY created_at, id', loopId).map(
      variantFrom,
    );
  }

  /** A trial carries its own delta, so the row and the wire shape never diverge. */
  insertTrial(trial: Trial, roomId: RoomId): void {
    if (trial.scoreDelta === null) {
      throw new Error(`trial ${trial.id} has no measured delta to store`);
    }
    this.run(
      `INSERT INTO trials (id, room_id, loop_id, variant_id, run_id, score, score_delta,
                           outcome_json, measured_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      trial.id,
      roomId,
      trial.loopId,
      trial.variantId,
      trial.runId,
      trial.score,
      trial.scoreDelta,
      JSON.stringify(trial.outcome),
      trial.measuredAt,
    );
  }

  trials(roomId: RoomId): Trial[] {
    return this.select('SELECT * FROM trials WHERE room_id = ? ORDER BY measured_at, id', roomId).map(
      trialFrom,
    );
  }

  insertVariantSource(variantId: VariantId, source: PrototypeSource): void {
    this.run(
      'INSERT INTO variant_sources (variant_id, source_json) VALUES (?, ?)',
      variantId,
      JSON.stringify(source),
    );
  }

  variantSourcesForLoop(loopId: LoopId): Map<VariantId, PrototypeSource> {
    const sources = new Map<VariantId, PrototypeSource>();
    for (const row of this.select(
      `SELECT s.source_json, s.variant_id FROM variant_sources s
       JOIN variants v ON v.id = s.variant_id
       WHERE v.loop_id = ?`,
      loopId,
    )) {
      sources.set(VariantId.parse(text(row, 'variant_id')), variantSourceFrom(row));
    }
    return sources;
  }

  trialsForLoop(loopId: LoopId): Trial[] {
    return this.select(
      'SELECT * FROM trials WHERE loop_id = ? ORDER BY measured_at, id',
      loopId,
    ).map(trialFrom);
  }

  // --- cherry-pick merges ---------------------------------------------------

  insertMerge(merge: CherryPickRequest): void {
    this.run(
      `INSERT INTO merges (id, room_id, source_branch_id, source_object_id, source_revision_id,
                           target_object_id, target_revision_id, parts_json, candidate_revision_id,
                           conflict, status, requested_by_json, accepted_by_json, created_at,
                           updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      merge.id,
      merge.roomId,
      merge.sourceBranchId,
      merge.sourceObjectId,
      merge.sourceRevisionId,
      merge.targetObjectId,
      merge.targetRevisionId,
      JSON.stringify(merge.parts),
      merge.candidateRevisionId,
      merge.conflict,
      merge.status,
      JSON.stringify(merge.requestedBy),
      merge.acceptedBy === null ? null : JSON.stringify(merge.acceptedBy),
      merge.createdAt,
      merge.updatedAt,
    );
  }

  merge(mergeId: MergeRequestId): CherryPickRequest | null {
    const row = this.selectOne('SELECT * FROM merges WHERE id = ?', mergeId);
    return row === null ? null : mergeFrom(row);
  }

  acceptMerge(
    mergeId: MergeRequestId,
    acceptedBy: HumanActor,
    candidateRevisionId: RevisionId,
    updatedAt: IsoDateTime,
  ): CherryPickRequest {
    this.run(
      `UPDATE merges SET status = 'accepted', accepted_by_json = ?, candidate_revision_id = ?,
                         updated_at = ?
       WHERE id = ?`,
      JSON.stringify(acceptedBy),
      candidateRevisionId,
      updatedAt,
      mergeId,
    );
    const merge = this.merge(mergeId);
    if (merge === null) throw new Error(`merge ${mergeId} vanished during an update`);
    return merge;
  }

  mergeAttempt(mergeId: MergeRequestId): MergeAttemptRow {
    const row = this.selectOne(
      'SELECT merge_branch_id, attempt_revision_id FROM merges WHERE id = ?',
      mergeId,
    );
    if (row === null) throw new Error(`merge ${mergeId} does not exist`);
    return mergeAttemptFrom(row);
  }

  /**
   * Records one synthesis attempt. A pass names the candidate a human may promote and
   * moves the merge to `synthesized`; a fail leaves `candidateRevisionId` null, marks
   * the merge conflicted and drops it back to `ready`, so a red candidate can never be
   * mistaken for a green one.
   */
  recordSynthesis(
    mergeId: MergeRequestId,
    input: {
      readonly candidateRevisionId: RevisionId | null;
      readonly status: CherryPickRequest['status'];
      readonly mergeBranchId: BranchId;
      readonly attemptRevisionId: RevisionId;
      readonly conflict: CherryPickRequest['conflict'];
      readonly updatedAt: IsoDateTime;
    },
  ): CherryPickRequest {
    this.run(
      `UPDATE merges SET candidate_revision_id = ?, status = ?, merge_branch_id = ?,
                         attempt_revision_id = ?, conflict = ?, updated_at = ?
       WHERE id = ?`,
      input.candidateRevisionId,
      input.status,
      input.mergeBranchId,
      input.attemptRevisionId,
      input.conflict,
      input.updatedAt,
      mergeId,
    );
    const merge = this.merge(mergeId);
    if (merge === null) throw new Error(`merge ${mergeId} vanished during an update`);
    return merge;
  }

  // --- room events (seq-indexed reads) ---------------------------------------
  // Written by RoomHub.publish, where the room sequence is assigned; read by the
  // MCP read_room tool to answer "what changed after this sequence".

  recordRoomEvent(
    roomId: RoomId,
    seq: number,
    objectId: ObjectId | null,
    type: string,
    createdAt: IsoDateTime,
  ): void {
    this.run(
      'INSERT INTO room_events (room_id, seq, object_id, type, created_at) VALUES (?, ?, ?, ?, ?)',
      roomId,
      seq,
      objectId,
      type,
      createdAt,
    );
  }

  /** Every event up to and including `seq`, in sequence order: the replay index. */
  roomEventsUpTo(
    roomId: RoomId,
    seq: number,
  ): { readonly seq: number; readonly objectId: ObjectId | null; readonly type: string }[] {
    return this.select(
      `SELECT seq, object_id, type FROM room_events
       WHERE room_id = ? AND seq <= ? ORDER BY seq`,
      roomId,
      seq,
    ).map((row) => ({
      seq: numeric(row, 'seq'),
      objectId:
        optionalText(row, 'object_id') === null
          ? null
          : ObjectId.parse(optionalText(row, 'object_id')),
      type: text(row, 'type'),
    }));
  }

  /** The moment the boundary sequence happened: the newest event at or before it. */
  roomEventAt(roomId: RoomId, seq: number): IsoDateTime | null {
    const row = this.selectOne(
      'SELECT MAX(seq) AS seq FROM room_events WHERE room_id = ? AND seq <= ?',
      roomId,
      seq,
    );
    const at = row === null ? null : optionalNumeric(row, 'seq');
    if (at === null) return null;
    const event = this.selectOne(
      'SELECT created_at FROM room_events WHERE room_id = ? AND seq = ?',
      roomId,
      at,
    );
    if (event === null) return null;
    return optionalText(event, 'created_at');
  }

  // --- screenshots ----------------------------------------------------------

  insertScreenshot(shot: StoredScreenshot): void {
    this.run(
      `INSERT INTO check_screenshots (run_id, room_id, object_id, revision_id, viewport,
                                      content_type, byte_size, bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, viewport) DO UPDATE SET
         revision_id = excluded.revision_id,
         bytes = excluded.bytes,
         byte_size = excluded.byte_size,
         created_at = excluded.created_at`,
      shot.runId,
      shot.roomId,
      shot.objectId,
      shot.revisionId,
      shot.viewport,
      shot.contentType,
      shot.byteSize,
      shot.bytes,
      shot.createdAt,
    );
  }

  /** The newest shot of one revision at one viewport: what the canvas should show. */
  screenshot(
    roomId: RoomId,
    objectId: ObjectId,
    revisionId: RevisionId,
    viewport: string,
  ): StoredScreenshot | null {
    const row = this.selectOne(
      `SELECT run_id, room_id, object_id, revision_id, viewport, content_type, byte_size, bytes,
              created_at
       FROM check_screenshots
       WHERE room_id = ? AND object_id = ? AND revision_id = ? AND viewport = ?
       ORDER BY created_at DESC, run_id DESC LIMIT 1`,
      roomId,
      objectId,
      revisionId,
      viewport,
    );
    if (row === null) return null;
    return {
      runId: RunId.parse(text(row, 'run_id')),
      roomId: RoomId.parse(text(row, 'room_id')),
      objectId: ObjectId.parse(text(row, 'object_id')),
      revisionId: RevisionId.parse(text(row, 'revision_id')),
      viewport: text(row, 'viewport'),
      contentType: text(row, 'content_type'),
      byteSize: numeric(row, 'byte_size'),
      bytes: Buffer.from(column(row, 'bytes') as Uint8Array),
      createdAt: text(row, 'created_at'),
    };
  }

  // --- live state -----------------------------------------------------------

  /** The room's state counter: the version a reconnecting client compares against. */
  stateSeq(roomId: RoomId): number {
    const row = this.selectOne('SELECT state_seq FROM rooms WHERE id = ?', roomId);
    if (row === null) throw new Error(`room ${roomId} does not exist`);
    return numeric(row, 'state_seq');
  }

  stateEntries(roomId: RoomId): StateEntry[] {
    return this.select(
      'SELECT key, value_json, updated_by_json, updated_at, state_seq FROM room_state WHERE room_id = ? ORDER BY key',
      roomId,
    ).map(stateEntryFrom);
  }

  /** Serialized bytes the room already holds, so a patch is measured against the ceiling. */
  stateBytes(roomId: RoomId): number {
    const row = this.selectOne(
      'SELECT COALESCE(SUM(LENGTH(value_json)), 0) AS bytes FROM room_state WHERE room_id = ?',
      roomId,
    );
    return row === null ? 0 : numeric(row, 'bytes');
  }

  /**
   * Applies one patch under a new state sequence. The counter bump and the key writes
   * are one transaction, so the sequence a client sees always describes a state that
   * exists: no reader can observe seq N with half of patch N applied.
   */
  applyStatePatch(input: {
    readonly roomId: RoomId;
    readonly cardId: ObjectId;
    readonly patch: Readonly<Record<string, JsonValue | null>>;
    readonly actor: ActorIdentity;
    readonly at: IsoDateTime;
  }): { readonly stateSeq: number; readonly entries: readonly StateEntry[] } {
    return this.transaction(() => {
      this.run('UPDATE rooms SET state_seq = state_seq + 1 WHERE id = ?', input.roomId);
      const stateSeq = this.stateSeq(input.roomId);
      const touched: StateEntry[] = [];
      for (const [name, value] of Object.entries(input.patch)) {
        const key = `${input.cardId}/${name}`;
        if (value === null) {
          this.run('DELETE FROM room_state WHERE room_id = ? AND key = ?', input.roomId, key);
          continue;
        }
        this.run(
          `INSERT INTO room_state (room_id, key, value_json, updated_by_json, updated_at, state_seq)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(room_id, key) DO UPDATE SET
             value_json = excluded.value_json,
             updated_by_json = excluded.updated_by_json,
             updated_at = excluded.updated_at,
             state_seq = excluded.state_seq`,
          input.roomId,
          key,
          JSON.stringify(value),
          JSON.stringify(input.actor),
          input.at,
          stateSeq,
        );
        touched.push(
          StateEntry.parse({
            key,
            value,
            updatedBy: input.actor,
            updatedAt: input.at,
            stateSeq,
          }),
        );
      }
      return { stateSeq, entries: touched };
    });
  }

  // --- room providers -------------------------------------------------------

  /**
   * One row per room. `api_key` is replaced only when a new one is supplied, so an
   * owner changing the model or the URL does not have to paste the secret again.
   */
  upsertRoomProvider(provider: RoomProvider): void {
    this.run(
      `INSERT INTO room_providers (room_id, base_url, model, api_key, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(room_id) DO UPDATE SET
         base_url = excluded.base_url,
         model = excluded.model,
         api_key = excluded.api_key,
         updated_at = excluded.updated_at,
         updated_by = excluded.updated_by`,
      provider.roomId,
      provider.baseUrl,
      provider.model,
      provider.apiKey,
      provider.updatedAt,
      provider.updatedBy,
    );
  }

  roomProvider(roomId: RoomId): RoomProvider | null {
    const row = this.selectOne(
      'SELECT room_id, base_url, model, api_key, updated_at, updated_by FROM room_providers WHERE room_id = ?',
      roomId,
    );
    return row === null ? null : roomProviderFrom(row);
  }

  /** The highest room sequence that touched each object in the room. */
  lastEventSeqByObject(roomId: RoomId): Map<ObjectId, number> {
    const rows = this.select(
      'SELECT object_id, MAX(seq) AS seq FROM room_events WHERE room_id = ? AND object_id IS NOT NULL GROUP BY object_id',
      roomId,
    );
    const byObject = new Map<ObjectId, number>();
    for (const row of rows) {
      byObject.set(text(row, 'object_id') as ObjectId, numeric(row, 'seq'));
    }
    return byObject;
  }
}
