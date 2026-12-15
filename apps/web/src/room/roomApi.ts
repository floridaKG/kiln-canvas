import {
  AttentionReport,
  AutoresearchLoop as LoopSchema,
  Branch,
  Card as CardSchema,
  CheckRun,
  CheckSuite,
  CherryPickRequest,
  CompareResult,
  Decision as DecisionSchema,
  ErrorEnvelope,
  ObjectId,
  Proposal as ProposalSchema,
  Revision,
  RevisionId,
  RoomState as RoomStateSchema,
  type JsonValue,
  RippleResponse,
  Trial,
  Variant,
  type AttentionReport as AttentionReportValue,
  type AutoresearchLoop,
  type Card,
  type CompareResult as CompareResultValue,
  type Decision,
  type ErrorCode,
  type MergePart,
  type Proposal,
  type PrototypeContent,
  type RippleResponse as RippleResponseValue,
  type RoomId,
  type RoomState,
  type SharedRevisionPayload,
  type StaleBaseConflict,
} from '@kiln/protocol';

/** What a compare call names: two revisions of one card, or one open proposal. */
export type CompareQuery =
  | { objectId: string; leftRevisionId: RevisionId; rightRevisionId: RevisionId }
  | { proposalId: string };

/**
 * A refused call, keeping the envelope the server sent. Without this a 409 is just
 * a string, and a client cannot tell "the room moved, refetch" from "this request
 * was never right" — the difference between re-comparing and retrying blind.
 */
export class RoomApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | null,
    message: string,
    readonly conflict: StaleBaseConflict | null,
  ) {
    super(message);
    this.name = 'RoomApiError';
  }
}

function failureFrom(status: number, body: unknown): RoomApiError {
  const parsed = ErrorEnvelope.safeParse(body);
  if (parsed.success) {
    const envelope = parsed.data;
    if (envelope.type === 'conflict') {
      return new RoomApiError(status, envelope.code, envelope.message, envelope);
    }
    return new RoomApiError(status, envelope.code, envelope.message, null);
  }
  return new RoomApiError(status, null, `HTTP ${status}`, null);
}

/**
 * The L08 surface: fork, race and synthesize. Every call goes to the room
 * authority; nothing here computes a score or a revision locally.
 */
export class RoomApi {
  constructor(
    private readonly origin: string,
    private readonly roomId: RoomId,
    private readonly token: string,
  ) {}

  private async call<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.origin}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.token}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text.length === 0 ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    if (!response.ok) throw failureFrom(response.status, parsed);
    return parsed as T;
  }

  /** Latest revision of a card, from the room snapshot's revision list. */
  async headRevision(objectId: string): Promise<Revision | null> {
    const snapshot = await this.call<{ revisions: unknown[] }>('GET', `/rooms/${this.roomId}`);
    const revisions = Revision.array().parse(snapshot.revisions).filter(
      (revision) => revision.objectId === objectId,
    );
    return revisions.reduce<Revision | null>(
      (head, revision) => (head === null || revision.seq > head.seq ? revision : head),
      null,
    );
  }

  /** A fork is a real sibling card, so a cherry-pick has distinct source and target. */
  async createCard(input: {
    content: PrototypeContent;
    x: number;
    y: number;
    width: number;
    height: number;
    zIndex: number;
  }): Promise<Card> {
    return CardSchema.parse(await this.call('POST', `/rooms/${this.roomId}/cards`, input));
  }

  async snapshot(): Promise<{ revisions: Revision[]; cards: Card[] }> {
    const body = await this.call<{ revisions: unknown[]; cards: unknown[] }>('GET', `/rooms/${this.roomId}`);
    return { revisions: Revision.array().parse(body.revisions), cards: CardSchema.array().parse(body.cards) };
  }

  /**
   * Writes one card's live state. `null` removes the key, which is the room's own
   * convention, so a caller never has to distinguish "remove" from "store null".
   *
   * The answer is the whole room state; the browser does not need it, because the
   * authority also publishes a snapshot carrying the new `stateSeq`, and applying
   * both would race. It is returned so a caller can use it when there is no socket.
   */
  async writeState(cardId: string, patch: Record<string, JsonValue | null>): Promise<RoomState> {
    const body = await this.call<{ state: unknown }>('PUT', `/rooms/${this.roomId}/state`, { cardId, patch });
    return RoomStateSchema.parse(asRecord(body, 'state response')['state']);
  }

  /** One card's slice of the live state, for a tab that joined before a write landed. */
  async readState(): Promise<RoomState> {
    const body = await this.call<{ state: unknown }>('GET', `/rooms/${this.roomId}/state`);
    return RoomStateSchema.parse(asRecord(body, 'state response')['state']);
  }

  async createBranch(objectId: string, name: string, fromRevisionId: RevisionId): Promise<Branch> {
    return Branch.parse(
      await this.call('POST', `/rooms/${this.roomId}/branches`, { objectId, name, fromRevisionId }),
    );
  }

  async createLoop(objectId: string): Promise<{ loop: AutoresearchLoop; suite: CheckSuite }> {
    const body = await this.call<{ loop: unknown; suite: unknown }>('POST', `/rooms/${this.roomId}/loops`, {
      objectId,
      metricName: 'checks-passing',
      direction: 'maximize',
      iterationBudget: 12,
    });
    return { loop: LoopSchema.parse(body.loop), suite: CheckSuite.parse(body.suite) };
  }

  async recordTrial(
    loopId: string,
    branchId: string,
    revisionId: RevisionId,
    label: string,
    params: Record<string, string | number | boolean>,
  ): Promise<{ variant: Variant; run: CheckRun; trial: Trial; loop: AutoresearchLoop }> {
    const body = await this.call<{ variant: unknown; run: unknown; trial: unknown; loop: unknown }>(
      'POST',
      `/rooms/${this.roomId}/loops/${loopId}/trials`,
      { branchId, revisionId, label, params },
    );
    return {
      variant: Variant.parse(body.variant),
      run: CheckRun.parse(body.run),
      trial: Trial.parse(body.trial),
      loop: LoopSchema.parse(body.loop),
    };
  }

  async createMerge(input: {
    sourceBranchId: string | null;
    sourceObjectId: string;
    sourceRevisionId: RevisionId;
    targetObjectId: string;
    targetRevisionId: RevisionId;
    parts: MergePart[];
  }): Promise<CherryPickRequest> {
    return CherryPickRequest.parse(await this.call('POST', `/rooms/${this.roomId}/merges`, input));
  }

  async acceptMerge(mergeId: string, candidate: SharedRevisionPayload): Promise<CherryPickRequest> {
    return CherryPickRequest.parse(
      await this.call('POST', `/rooms/${this.roomId}/merges/${mergeId}/accept`, { candidate }),
    );
  }

  /**
   * Files a proposal against an explicit base revision. The base is the bound
   * context the human saw, not whatever the head happens to be at send time.
   */
  async createProposal(input: {
    objectId: string;
    baseRevisionId: RevisionId;
    payload: SharedRevisionPayload;
  }): Promise<Proposal> {
    return ProposalSchema.parse(
      await this.call('POST', `/rooms/${this.roomId}/proposals`, {
        draft: input,
        origin: { kind: 'direct' },
      }),
    );
  }

  /** Landing a revision is how a fork's content is stored on its own branch. */
  async landRevision(objectId: string, payload: PrototypeContent, baseRevisionId: RevisionId): Promise<Revision> {
    return Revision.parse(
      await this.call('POST', `/rooms/${this.roomId}/cards/${objectId}/revisions`, {
        payload,
        baseRevisionId,
      }),
    );
  }

  /**
   * One card's own chain in `seq` order, with the head named. This is the list a
   * History view restores from, read from the authority rather than reconstructed
   * from whatever revisions this tab happens to have seen.
   */
  async cardHistory(objectId: string): Promise<CardHistory> {
    const body = await this.call<unknown>('GET', `/rooms/${this.roomId}/cards/${objectId}/history`);
    return parseCardHistory(body);
  }

  /**
   * Restore by appending: the named revision's payload comes back as a new head.
   * `baseRevisionId` is the head the human was looking at, so a moved head is
   * refused with a 409 instead of silently restoring over someone else's work.
   */
  async restoreRevision(
    objectId: string,
    input: { revisionId: RevisionId; baseRevisionId: RevisionId },
  ): Promise<RestoreOutcome> {
    const body = await this.call<unknown>(
      'POST',
      `/rooms/${this.roomId}/cards/${objectId}/restore`,
      input,
    );
    return parseRestoreOutcome(body);
  }

  /**
   * Two revisions of one card, or one proposal against the revision it was drafted
   * on. The typed diff is computed by the authority, so the Compare view renders
   * the entries it receives instead of deriving its own.
   */
  async compare(query: CompareQuery): Promise<CompareResultValue> {
    const params: Record<string, string> =
      'proposalId' in query
        ? { proposalId: query.proposalId }
        : {
            objectId: query.objectId,
            leftRevisionId: query.leftRevisionId,
            rightRevisionId: query.rightRevisionId,
          };
    const search = new URLSearchParams(params).toString();
    return CompareResult.parse(await this.call<unknown>('GET', `/rooms/${this.roomId}/compare?${search}`));
  }

  /**
   * Records a human decision. Approve/decline answer a proposal and never land a
   * revision themselves; the server refuses an agent actor before any scope check.
   */
  async recordDecision(input: {
    objectId: string;
    revisionId: RevisionId;
    baseRevisionId: RevisionId;
    kind: 'approve' | 'decline' | 'restore';
    rationale: string;
    proposalId?: string;
  }): Promise<Decision> {
    return DecisionSchema.parse(await this.call('POST', `/rooms/${this.roomId}/decisions`, input));
  }

  /**
   * "Needs my attention", scoped by the server to the token's sponsor. There is no
   * sponsor parameter: asking for someone else's inbox is not expressible here.
   */
  async attention(): Promise<AttentionReportValue> {
    return AttentionReport.parse(await this.call('GET', `/rooms/${this.roomId}/attention`));
  }

  /**
   * One click on a stale card: names the upstream revision that moved and lets the
   * authority find the dependents, draft the change and pin each proposal to its
   * edge. `createdProposalIds` is empty when the same ripple already exists, so a
   * double click does not look like a new proposal.
   */
  async forwardRipple(input: {
    sourceObjectId: string;
    sourceRevisionId: string;
  }): Promise<RippleResponseValue> {
    return RippleResponse.parse(
      await this.call('POST', `/rooms/${this.roomId}/ripples/forward`, input),
    );
  }

  /**
   * Promotes a pin comment back to the brief and tasks cards that drove the
   * prototype. The comment is the whole request; its insight and its revision come
   * from the row the server already holds.
   */
  async reverseRipple(input: { commentId: string }): Promise<RippleResponseValue> {
    return RippleResponse.parse(
      await this.call('POST', `/rooms/${this.roomId}/ripples/reverse`, input),
    );
  }
}

/** One card's chain as the authority holds it, in `seq` order. */
export interface CardHistory {
  objectId: string;
  headRevisionId: RevisionId | null;
  revisions: Revision[];
}

/** What a restore answers: the appended head, the decision that allowed it, the card. */
export interface RestoreOutcome {
  decision: Decision;
  revision: Revision;
  card: Card;
}

function asRecord(body: unknown, what: string): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new RoomApiError(200, null, `${what} was not an object`, null);
  }
  return body as Record<string, unknown>;
}

/**
 * The two L12 response shapes are composed from protocol schemas rather than
 * re-declared: every field is validated by the same `Revision`/`Card`/`Decision`
 * parser the rest of the client uses, so a server change breaks here loudly.
 */
function parseCardHistory(body: unknown): CardHistory {
  const record = asRecord(body, 'card history');
  return {
    objectId: ObjectId.parse(record['objectId']),
    headRevisionId:
      record['headRevisionId'] === null || record['headRevisionId'] === undefined
        ? null
        : RevisionId.parse(record['headRevisionId']),
    revisions: Revision.array().parse(record['revisions']),
  };
}

function parseRestoreOutcome(body: unknown): RestoreOutcome {
  const record = asRecord(body, 'restore');
  return {
    decision: DecisionSchema.parse(record['decision']),
    revision: Revision.parse(record['revision']),
    card: CardSchema.parse(record['card']),
  };
}

/** A card's prototype content at a given revision (falls back to the card itself). */
export function prototypeAt(card: Card, revision: Revision | null): PrototypeContent | null {
  if (revision !== null && revision.payload.type === 'prototype') return revision.payload;
  if (card.type === 'prototype') {
    const { id, roomId, x, y, width, height, zIndex, ownerSponsorId, createdAt, updatedAt, lastCheckRunId, ...content } = card;
    void id; void roomId; void x; void y; void width; void height; void zIndex;
    void ownerSponsorId; void createdAt; void updatedAt; void lastCheckRunId;
    return content;
  }
  return null;
}
