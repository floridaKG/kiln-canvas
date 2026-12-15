import {
  Card as CardSchema,
  Decision as DecisionSchema,
  Proposal as ProposalSchema,
  ProposalId,
  Revision,
  RoomId,
  type Card,
  type Decision,
  type Proposal,
} from '@kiln/protocol';

/**
 * The approval queue as `GET /rooms/:id/approvals` serves it. The room owns this
 * shape and `packages/protocol` does not export it, so the client restates it here
 * and validates every field through the protocol schemas below: a server change
 * breaks at the parse rather than reaching the UI as a half-populated row.
 */
export type ApprovalChecks =
  | { readonly status: 'passing'; readonly passed: number; readonly total: number }
  | { readonly status: 'none' }
  | { readonly status: 'failing'; readonly passed: number; readonly total: number; readonly failing: readonly string[] };

export interface ApprovalEntry {
  readonly proposal: Proposal;
  readonly card: Card;
  readonly checks: ApprovalChecks;
  readonly baseIsHead: boolean;
  readonly stale: boolean;
  readonly ready: boolean;
  /** The room's own sentence for why this entry is or is not ready. */
  readonly reason: string;
}

export interface ApprovalQueue {
  readonly roomId: RoomId;
  readonly entries: readonly ApprovalEntry[];
}

export interface AcceptedApproval {
  readonly proposalId: ProposalId;
  readonly revision: Revision;
  readonly decision: Decision;
}

export interface RefusedApproval {
  readonly proposalId: ProposalId;
  /** The room's refusal code, e.g. `stale-base`; kept so a UI can branch on it. */
  readonly code: string;
  readonly reason: string;
}

export interface AcceptApprovalsResponse {
  readonly roomId: RoomId;
  readonly accepted: readonly AcceptedApproval[];
  readonly refused: readonly RefusedApproval[];
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} was not an object`);
  }
  return value as Record<string, unknown>;
}

function asArray(value: unknown, what: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${what} was not an array`);
  return value;
}

function count(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`approval checks had no ${key} count`);
  }
  return value;
}

function flag(record: Record<string, unknown>, key: string, what: string): boolean {
  const value = record[key];
  if (typeof value !== 'boolean') throw new Error(`${what} had no ${key} flag`);
  return value;
}

function text(record: Record<string, unknown>, key: string, what: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error(`${what} had no ${key}`);
  return value;
}

/**
 * Checks arrive as a discriminated union, and an unrecognised status is refused
 * rather than coerced: guessing `passing` would let the queue offer an accept the
 * room would then reject, and guessing `failing` would hide a passable proposal.
 */
function parseChecks(value: unknown): ApprovalChecks {
  const record = asRecord(value, 'approval checks');
  const status = record['status'];
  if (status === 'none') return { status: 'none' };
  if (status === 'passing') {
    return { status: 'passing', passed: count(record, 'passed'), total: count(record, 'total') };
  }
  if (status === 'failing') {
    const failing = asArray(record['failing'], 'the failing checks').map((line) => {
      if (typeof line !== 'string') throw new Error('a failing check line was not text');
      return line;
    });
    return { status: 'failing', passed: count(record, 'passed'), total: count(record, 'total'), failing };
  }
  throw new Error(`unknown approval check status ${String(status)}`);
}

function parseEntry(value: unknown, index: number): ApprovalEntry {
  const what = `approval entry ${index}`;
  const record = asRecord(value, what);
  return {
    proposal: ProposalSchema.parse(record['proposal']),
    card: CardSchema.parse(record['card']),
    checks: parseChecks(record['checks']),
    baseIsHead: flag(record, 'baseIsHead', what),
    stale: flag(record, 'stale', what),
    ready: flag(record, 'ready', what),
    reason: text(record, 'reason', what),
  };
}

export function parseApprovalQueue(body: unknown): ApprovalQueue {
  const record = asRecord(body, 'the approval queue');
  const entries = asArray(record['entries'], 'the approval queue entries').map(parseEntry);
  return { roomId: RoomId.parse(record['roomId']), entries };
}

export function parseAcceptApprovals(body: unknown): AcceptApprovalsResponse {
  const record = asRecord(body, 'the accept response');
  const accepted = asArray(record['accepted'], 'the accepted proposals').map((value) => {
    const entry = asRecord(value, 'an accepted proposal');
    return {
      proposalId: ProposalId.parse(entry['proposalId']),
      revision: Revision.parse(entry['revision']),
      decision: DecisionSchema.parse(entry['decision']),
    };
  });
  const refused = asArray(record['refused'], 'the refused proposals').map((value) => {
    const entry = asRecord(value, 'a refused proposal');
    return {
      proposalId: ProposalId.parse(entry['proposalId']),
      code: text(entry, 'code', 'a refused proposal'),
      reason: text(entry, 'reason', 'a refused proposal'),
    };
  });
  return { roomId: RoomId.parse(record['roomId']), accepted, refused };
}

/**
 * The ids a batch accept should carry. `ready` alone is not enough: a room bug that
 * flags a stale or failing entry ready must not put its id in a request, so the
 * entry's own evidence is re-checked here. Order is the server's, which is the order
 * a human reads the queue in.
 */
export function readyProposalIds(queue: ApprovalQueue): string[] {
  return queue.entries
    .filter((entry) => entry.ready && !entry.stale && entry.checks.status === 'passing')
    .map((entry) => String(entry.proposal.id));
}

export type ApprovalBucket = 'ready' | 'unchecked' | 'failing' | 'stale';

export interface ApprovalGroups {
  ready: ApprovalEntry[];
  unchecked: ApprovalEntry[];
  failing: ApprovalEntry[];
  stale: ApprovalEntry[];
}

/**
 * Staleness is checked before the checks are, because a stale proposal's checks ran
 * against a draft whose base has moved: reporting it as `failing` would blame the
 * author's work for the room's movement, and reporting it as `ready` would be a lie.
 */
export function approvalBucket(entry: ApprovalEntry): ApprovalBucket {
  if (entry.stale) return 'stale';
  if (entry.checks.status === 'failing') return 'failing';
  if (entry.checks.status === 'none') return 'unchecked';
  return 'ready';
}

/** The queue split for display, each group keeping the order the room sent. */
export function approvalGroups(queue: ApprovalQueue): ApprovalGroups {
  const groups: ApprovalGroups = { ready: [], unchecked: [], failing: [], stale: [] };
  for (const entry of queue.entries) groups[approvalBucket(entry)].push(entry);
  return groups;
}

/**
 * The header sentence. It names what is actually acceptable now, so a queue of
 * unchecked proposals never reads as work the human can clear in one click.
 */
export function approvalSummary(queue: ApprovalQueue): string {
  const total = queue.entries.length;
  if (total === 0) return 'Nothing is waiting for your decision';
  const ready = queue.entries.filter((entry) => entry.ready && !entry.stale && entry.checks.status === 'passing').length;
  const waiting = `${total} proposal${total === 1 ? '' : 's'} waiting`;
  return ready === 0 ? `${waiting} · nothing ready to accept` : `${waiting} · ${ready} ready to accept`;
}

/** How a row's checks read: the count is the room's, never recomputed here. */
export function checksLabel(checks: ApprovalChecks): string {
  if (checks.status === 'none') return 'no checks to run';
  return `${checks.passed}/${checks.total} checks pass`;
}

/** The landed half of a batch accept, for the confirmation line. */
export function acceptedLine(response: AcceptApprovalsResponse): string {
  const count = response.accepted.length;
  if (count === 0) return 'no proposals were accepted';
  return `${count} proposal${count === 1 ? '' : 's'} accepted`;
}

/**
 * One line per refusal, repeating the room's reason word for word. The client does
 * not paraphrase a refusal: the room knows why it said no, and a reworded reason
 * would hide which of `stale-base`, `checks-failing` or `not-yours-to-decide` fired.
 */
export function refusalLines(response: AcceptApprovalsResponse): string[] {
  return response.refused.map((entry) => `${entry.proposalId}: ${entry.reason}`);
}

export interface AcceptanceOutcome {
  acceptedCount: number;
  refusedCount: number;
  message: string;
}

/** Both counts in one sentence, so a partial accept never reads as a full one. */
export function acceptanceOutcome(response: AcceptApprovalsResponse): AcceptanceOutcome {
  const acceptedCount = response.accepted.length;
  const refusedCount = response.refused.length;
  return {
    acceptedCount,
    refusedCount,
    message: `${acceptedCount} accepted · ${refusedCount} refused`,
  };
}
