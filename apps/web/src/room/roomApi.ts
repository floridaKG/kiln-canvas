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
  LoopId,
  ObjectId,
  Proposal as ProposalSchema,
  ProposalId,
  PrototypeSectionIndex,
  ComposeSectionsBody,
  ComposeSectionsResponse,
  Revision,
  RevisionId,
  RoomSnapshot,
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
import type { LoopFrontier } from '../canvas/frontier';
import {
  parseAcceptApprovals,
  parseApprovalQueue,
  type AcceptApprovalsResponse,
  type ApprovalQueue,
} from '../canvas/approvals';
import kilnRuntimeUrl from 'virtual:kiln-runtime-url';

/** The result of compiling one prototype revision, for a frame to mount or report. */
export type CompiledOutcome =
  | { readonly ok: true; readonly module: string; readonly revisionId: string }
  | { readonly ok: false; readonly message: string; readonly lines: readonly string[] };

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

  /**
   * Compiles one prototype revision into a runnable ES module.
   *
   * A compile failure is an answer, not an exception: the room sends the compiler's
   * own diagnostics and the canvas renders them where the mockup would be, so a
   * broken prototype is legible instead of blank.
   */
  async compile(objectId: string, revisionId?: RevisionId): Promise<CompiledOutcome> {
    const response = await fetch(
      `${this.origin}/rooms/${this.roomId}/cards/${objectId}/compile`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.token}`,
        },
        body: JSON.stringify(revisionId === undefined ? {} : { revisionId }),
      },
    );
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text.length === 0 ? undefined : JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    const record = parsed === null || typeof parsed !== 'object' ? {} : (parsed as Record<string, unknown>);
    if (record['status'] === 'compiled' && typeof record['module'] === 'string') {
      return { ok: true, module: record['module'], revisionId: String(record['revisionId'] ?? '') };
    }
    if (record['status'] === 'failed') {
      const diagnostics = Array.isArray(record['diagnostics']) ? record['diagnostics'] : [];
      return {
        ok: false,
        message: typeof record['message'] === 'string' ? record['message'] : 'this prototype does not compile',
        lines: diagnostics.map((diagnostic) => {
          const entry = diagnostic === null || typeof diagnostic !== 'object' ? {} : (diagnostic as Record<string, unknown>);
          const text = typeof entry['text'] === 'string' ? entry['text'] : 'unknown compiler error';
          const line = typeof entry['line'] === 'number' ? entry['line'] : null;
          return line === null ? text : `line ${line}: ${text}`;
        }),
      };
    }
    // Anything else is the transport or the room refusing, and the envelope's own
    // message is the honest thing to show.
    const failure = failureFrom(response.status, parsed);
    return { ok: false, message: failure.message, lines: [] };
  }

  /** The app's own runtime chunk, which the frame cannot fetch for itself. */
  async runtimeSource(): Promise<string> {
    const response = await fetch(kilnRuntimeUrl);
    if (!response.ok) throw new Error(`the runtime chunk did not load (HTTP ${response.status})`);
    return response.text();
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

  async snapshot(): Promise<{ revisions: Revision[]; cards: Card[]; loops: AutoresearchLoop[] }> {
    const body = await this.call<{ revisions: unknown[]; cards: unknown[]; loops?: unknown[] }>(
      'GET',
      `/rooms/${this.roomId}`,
    );
    return {
      revisions: Revision.array().parse(body.revisions),
      cards: CardSchema.array().parse(body.cards),
      loops: LoopSchema.array().parse(body.loops ?? []),
    };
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

  /**
   * The room's history, which is the only read that carries `checkRuns`: the
   * snapshot does not, and live run events are gone after a reload. The panel
   * needs them to show a variant's receipts, so it reads this once per loop.
   */
  async checkRuns(): Promise<CheckRun[]> {
    const body = asRecord(await this.call('GET', `/rooms/${this.roomId}/history`), 'room history');
    const runs = Array.isArray(body['checkRuns']) ? body['checkRuns'] : [];
    return runs.map((run) => CheckRun.parse(run));
  }

  /**
   * The loop's score frontier: the server's own points, in its measurement order,
   * each with the running best it computed. Nothing here re-derives a score.
   */
  async frontier(loopId: string): Promise<LoopFrontier> {
    const body = asRecord(
      await this.call('GET', `/rooms/${this.roomId}/loops/${loopId}/frontier`),
      'score frontier',
    );
    const points = Array.isArray(body['points']) ? body['points'] : [];
    return {
      loopId: typeof body['loopId'] === 'string' ? body['loopId'] : loopId,
      objectId: typeof body['objectId'] === 'string' ? body['objectId'] : '',
      direction: body['direction'] === 'minimize' ? 'minimize' : 'maximize',
      metricName: typeof body['metricName'] === 'string' ? body['metricName'] : 'score',
      bestScore: typeof body['bestScore'] === 'number' ? body['bestScore'] : null,
      bestVariantId: typeof body['bestVariantId'] === 'string' ? body['bestVariantId'] : null,
      points: points.map((value) => {
        const point = asRecord(value, 'frontier point');
        return {
          variantId: String(point['variantId']),
          parentVariantId:
            typeof point['parentVariantId'] === 'string' ? point['parentVariantId'] : null,
          label: typeof point['label'] === 'string' ? point['label'] : String(point['variantId']),
          trialSeq: typeof point['trialSeq'] === 'number' ? point['trialSeq'] : 1,
          trialId: String(point['trialId']),
          score: typeof point['score'] === 'number' ? point['score'] : 0,
          scoreDelta: typeof point['scoreDelta'] === 'number' ? point['scoreDelta'] : null,
          frontierScore: typeof point['frontierScore'] === 'number' ? point['frontierScore'] : 0,
          state:
            point['state'] === 'kept' || point['state'] === 'discarded' ? point['state'] : 'pending',
        };
      }),
    };
  }

  /**
   * A measured revision's screenshot. The route is bearer-authenticated and answers
   * PNG bytes, so this is a fetch rather than an `<img src>`: the token never goes
   * into a URL. A missing shot is the server's named 404, surfaced as null so the
   * panel can say "not captured" instead of showing a broken image.
   */
  async screenshot(
    objectId: string,
    revisionId: string,
    viewport: 'desktop' | 'mobile',
  ): Promise<Blob | null> {
    const response = await fetch(
      `${this.origin}/rooms/${this.roomId}/cards/${objectId}/revisions/${revisionId}/screenshot?viewport=${viewport}`,
      { method: 'GET', headers: { authorization: `Bearer ${this.token}` } },
    );
    if (response.status === 404) return null;
    if (!response.ok) {
      const text = await response.text();
      let parsed: unknown;
      try {
        parsed = text.length === 0 ? undefined : JSON.parse(text);
      } catch {
        parsed = undefined;
      }
      throw failureFrom(response.status, parsed);
    }
    return response.blob();
  }

  /**
   * The loop's tree: its pinned suite (so a check result can be named) and every
   * variant with the trials that measured it.
   */
  async loopTree(loopId: string): Promise<{ suite: CheckSuite; trials: Trial[] }> {
    const body = asRecord(
      await this.call('GET', `/rooms/${this.roomId}/loops/${loopId}`),
      'loop tree',
    );
    const variants = Array.isArray(body['variants']) ? body['variants'] : [];
    const trials: Trial[] = [];
    for (const value of variants) {
      const node = asRecord(value, 'loop variant');
      const measured = Array.isArray(node['trials']) ? node['trials'] : [];
      for (const trial of measured) trials.push(Trial.parse(trial));
    }
    return { suite: CheckSuite.parse(body['suite']), trials };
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

  /**
   * Asks the authority to compose and measure the merge's candidate. The body names
   * only an optional loop; the source content comes from the merge row and the
   * server's own generator, never from the client.
   */
  async synthesizeMerge(
    mergeId: string,
    input: { loopId?: string } = {},
  ): Promise<SynthesizeMergeResponse> {
    const body = input.loopId === undefined ? {} : { loopId: LoopId.parse(input.loopId) };
    return parseSynthesizeResponse(
      await this.call<unknown>(
        'POST',
        `/rooms/${this.roomId}/merges/${mergeId}/synthesize`,
        body,
      ),
    );
  }

  /**
   * Promotes the merge's server-composed candidate. The body is empty on purpose:
   * the authority refuses any content, so a client can never claim the candidate
   * it promotes, and a human is the only caller the server accepts.
   */
  async acceptMerge(mergeId: string): Promise<CherryPickRequest> {
    return CherryPickRequest.parse(
      await this.call('POST', `/rooms/${this.roomId}/merges/${mergeId}/accept`, {}),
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
   * The sections a prototype revision is made of, read out of its TSX by the
   * authority's own parser. A compose can only name the keys this returns.
   */
  async sections(objectId: string, revisionId: RevisionId): Promise<PrototypeSectionIndex> {
    return PrototypeSectionIndex.parse(
      await this.call<unknown>(
        'GET',
        `/rooms/${this.roomId}/cards/${objectId}/revisions/${revisionId}/sections`,
      ),
    );
  }

  /**
   * Composes a candidate from chosen sections of two branches and measures it. The
   * room stores the candidate and never accepts it, so a human still decides.
   */
  async composeSections(mergeId: string, body: ComposeSectionsBody): Promise<ComposeSectionsResponse> {
    return ComposeSectionsResponse.parse(
      await this.call<unknown>(
        'POST',
        `/rooms/${this.roomId}/merges/${mergeId}/compose`,
        ComposeSectionsBody.parse(body),
      ),
    );
  }

  /**
   * The room as of a sequence, for the Time-Travel scrubber. A read: the scrubber
   * never writes room state, and the room's own snapshot is the only history shown.
   */
  async replay(seq: number): Promise<RoomSnapshot> {
    return RoomSnapshot.parse(
      await this.call<unknown>('GET', `/rooms/${this.roomId}/replay?seq=${Math.trunc(seq)}`),
    );
  }

  /** Every branch in the room, so a compose can name two competing kept revisions. */
  async branches(): Promise<Branch[]> {
    const body = asRecord(await this.call<unknown>('GET', `/rooms/${this.roomId}/history`), 'room history');
    return Branch.array().parse(body['branches']);
  }

  /** The owner's approval backlog, ordered by what the room can actually accept. */
  async approvals(): Promise<ApprovalQueue> {
    return parseApprovalQueue(await this.call<unknown>('GET', `/rooms/${this.roomId}/approvals`));
  }

  /**
   * Accepts exactly the ready proposals in one transaction. The server refuses an
   * agent before it reads any id, and answers the refused ids with the room's own
   * reason so the queue can show why the rest stayed put.
   */
  async acceptApprovals(proposalIds: readonly string[]): Promise<AcceptApprovalsResponse> {
    const body = { proposalIds: ProposalId.array().min(1).max(50).parse(proposalIds) };
    return parseAcceptApprovals(
      await this.call<unknown>('POST', `/rooms/${this.roomId}/approvals/accept`, body),
    );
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

/** The authority's answer to a synthesize call: the candidate it stored and measured. */
export interface SynthesizeMergeResponse {
  readonly merge: CherryPickRequest;
  readonly branch: Branch;
  readonly candidateRevisionId: RevisionId | null;
  readonly revision: Revision;
  readonly run: CheckRun;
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
function parseSynthesizeResponse(body: unknown): SynthesizeMergeResponse {
  const record = asRecord(body, 'synthesize response');
  const candidate = record['candidateRevisionId'];
  return {
    merge: CherryPickRequest.parse(record['merge']),
    branch: Branch.parse(record['branch']),
    candidateRevisionId:
      candidate === null || candidate === undefined ? null : RevisionId.parse(candidate),
    revision: Revision.parse(record['revision']),
    run: CheckRun.parse(record['run']),
  };
}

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
