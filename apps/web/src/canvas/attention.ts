import type {
  AttentionEntry,
  AttentionReport,
  Card,
  CausalEdge,
  PinComment,
  Revision,
  StalenessRecord,
} from '@kiln/protocol';

/**
 * What the canvas shows for one attention entry, and what the human can do about
 * it. The entry the server sent is carried whole so the UI can render the fields
 * the server chose (verdict, origin, author) without re-deriving them.
 */
export interface AttentionRow {
  readonly key: string;
  readonly kind: AttentionEntry['kind'];
  readonly objectId: string;
  readonly objectTitle: string;
  readonly objectType: Card['type'] | null;
  /** The revision the entry is pinned to: the server's answer, never a guess. */
  readonly revisionId: string;
  readonly revisionSeq: number | null;
  /** False when this tab has not received that revision yet; the binding survives. */
  readonly revisionKnown: boolean;
  /**
   * True when the card's head has moved past the pinned revision. A pin that has
   * been superseded is history, not a request: it must not read as live work.
   */
  readonly superseded: boolean;
  /**
   * True when this tab cannot tell whether the pin is current, because it has not
   * received the pinned revision. That is not staleness and not a live request: the
   * only honest action is to open the card and read the room.
   */
  readonly unconfirmed: boolean;
  readonly headRevisionId: string | null;
  readonly headSeq: number | null;
  /** One sentence: why this arrived. */
  readonly reason: string;
  readonly action: AttentionAction;
  readonly entry: AttentionEntry;
}

/**
 * The act a row enables. Every one of these is a capability the room already
 * serves; nothing here is offered that the server would refuse.
 */
export type AttentionAction =
  | { readonly kind: 'ripple-forward'; readonly label: string }
  | { readonly kind: 'compare-pinned'; readonly label: string }
  | { readonly kind: 'compare-proposal'; readonly label: string; readonly proposalId: string }
  | { readonly kind: 'focus'; readonly label: string };

function str(value: unknown): string {
  return String(value);
}

/**
 * The inbox is sponsor-scoped on the server, and the client refuses to render a
 * report that names a different sponsor. A shared cache, a stale tab or a server
 * regression then shows nothing rather than someone else's work.
 */
export function visibleAttention(
  report: AttentionReport | null,
  sponsorId: string | null,
): AttentionEntry[] {
  if (report === null || sponsorId === null) return [];
  if (str(report.sponsorId) !== sponsorId) return [];
  return report.entries;
}

function revisionIndex(revisions: readonly Revision[]): Map<string, Revision> {
  return new Map(revisions.map((revision) => [str(revision.revisionId), revision]));
}

function headOf(revisions: readonly Revision[], objectId: string): Revision | null {
  return revisions
    .filter((revision) => str(revision.objectId) === objectId)
    .reduce<Revision | null>(
      (head, revision) => (head === null || revision.seq > head.seq ? revision : head),
      null,
    );
}

function cardOf(cards: readonly Card[], objectId: string): Card | null {
  return cards.find((card) => str(card.id) === objectId) ?? null;
}

function revLabel(seq: number | null, revisionId: string): string {
  return seq === null ? revisionId : `rev ${seq}`;
}

/**
 * Why a card is stale, in the terms the causal edge actually records: which
 * upstream card moved, to which revision, and which revision this card was last
 * reconciled against.
 */
export function staleReason(
  record: StalenessRecord,
  edges: readonly CausalEdge[],
  cards: readonly Card[],
  revisions: readonly Revision[],
): string {
  const source = cardOf(cards, str(record.sourceObjectId));
  const index = revisionIndex(revisions);
  const movedTo = index.get(str(record.staleSinceRevisionId)) ?? null;
  const edge = edges.find((candidate) => str(candidate.id) === str(record.edgeId)) ?? null;
  const reconciledAt =
    edge !== null && edge.from.kind === 'revision' ? index.get(str(edge.from.revisionId)) ?? null : null;
  const sourceLabel =
    source === null ? str(record.sourceObjectId) : `${source.type} "${source.title}"`;
  const moved = revLabel(movedTo?.seq ?? null, str(record.staleSinceRevisionId));
  const base = reconciledAt === null ? 'before this card existed' : revLabel(reconciledAt.seq, str(reconciledAt.revisionId));
  return `${sourceLabel} moved to ${moved}; this card was last reconciled at ${base}`;
}

/** The card's own staleness record, if any, for the node that renders it. */
export function staleRecordsByObject(
  stale: readonly StalenessRecord[],
): Map<string, StalenessRecord> {
  const records = new Map<string, StalenessRecord>();
  for (const record of stale) {
    // One record per dependent edge; the first is the one the card reports.
    if (!records.has(str(record.objectId))) records.set(str(record.objectId), record);
  }
  return records;
}

/** Reason text per card id, for the node badges. */
export function staleReasonsByObject(
  stale: readonly StalenessRecord[],
  edges: readonly CausalEdge[],
  cards: readonly Card[],
  revisions: readonly Revision[],
): Map<string, string> {
  const reasons = new Map<string, string>();
  for (const [objectId, record] of staleRecordsByObject(stale)) {
    reasons.set(objectId, staleReason(record, edges, cards, revisions));
  }
  return reasons;
}

/**
 * The forward-ripple request for a stale record. It names the upstream card and
 * the revision that moved — the exact shape `POST /ripples/forward` accepts — and
 * carries no content, because the draft is the authority's to write.
 */
export function forwardRippleRequest(record: StalenessRecord): {
  sourceObjectId: string;
  sourceRevisionId: string;
} {
  return {
    sourceObjectId: str(record.sourceObjectId),
    sourceRevisionId: str(record.staleSinceRevisionId),
  };
}

/**
 * The reverse-ripple request for a pin comment. The comment is the whole request:
 * the prototype it is pinned to and the upstream cards it teaches are derived by
 * the authority from the causal edges.
 */
export function reverseRippleRequest(comment: PinComment): { commentId: string } {
  return { commentId: str(comment.id) };
}

/**
 * Whether a pin comment can be proposed back at all. The server needs the comment
 * anchored to a specific revision of the prototype; an anchor with no revision
 * cannot be promoted, so the affordance is not offered.
 */
export function canProposeFromPin(comment: PinComment): boolean {
  return comment.anchor.objectId !== null && comment.anchor.revisionId !== null;
}

/** The upstream brief/tasks cards a pin comment will be proposed to. */
export function reverseRippleTargets(
  edges: readonly CausalEdge[],
  prototypeId: string,
  cards: readonly Card[],
): Card[] {
  const targets = new Map<string, Card>();
  for (const edge of edges) {
    if (str(edge.to.objectId) !== prototypeId) continue;
    if (edge.relation !== 'drives' && edge.relation !== 'revises') continue;
    const upstream = cardOf(cards, str(edge.from.objectId));
    if (upstream === null) continue;
    if (upstream.type !== 'brief' && upstream.type !== 'tasks') continue;
    targets.set(str(upstream.id), upstream);
  }
  return [...targets.values()];
}

function reasonFor(
  entry: AttentionEntry,
  revisions: readonly Revision[],
  edges: readonly CausalEdge[],
  cards: readonly Card[],
): string {
  switch (entry.kind) {
    case 'stale-card':
      return staleReason(
        {
          edgeId: entry.edgeId,
          objectId: entry.objectId,
          sourceObjectId: entry.sourceObjectId,
          staleSinceRevisionId: entry.staleSinceRevisionId,
          detectedAt: entry.detectedAt,
        },
        edges,
        cards,
        revisions,
      );
    case 'review-awaiting-verdict':
      return entry.verdict === 'pending'
        ? 'your verdict was requested on this revision'
        : 'changes were suggested on this revision and are still open';
    case 'proposal-awaiting-human-decision':
      return `an open ${entry.origin.kind} proposal is waiting for your decision`;
    default:
      // A kind this build does not know yet (the protocol grows additively) still
      // reports why it is here rather than rendering an empty entry.
      return reasonCarriedBy(entry) ?? 'this item needs your attention';
  }
}

/**
 * The `reason` an entry kind this build does not know carries. Read structurally so
 * a newer protocol's entry compiles and reads here without a cast.
 */
function reasonCarriedBy(entry: unknown): string | null {
  if (typeof entry !== 'object' || entry === null || !('reason' in entry)) return null;
  const reason: unknown = entry.reason;
  return typeof reason === 'string' && reason.length > 0 ? reason : null;
}

function actionFor(entry: AttentionEntry, superseded: boolean, unconfirmed: boolean): AttentionAction {
  if (superseded || unconfirmed) {
    // A superseded pin has no live request, and an unconfirmed one cannot be shown
    // as live: both hand the human to the card rather than to an action that may
    // address a revision they never saw.
    return { kind: 'focus', label: 'Open card' };
  }
  switch (entry.kind) {
    case 'stale-card':
      return { kind: 'ripple-forward', label: 'Ripple forward' };
    case 'review-awaiting-verdict':
      return { kind: 'compare-pinned', label: 'See what changed' };
    case 'proposal-awaiting-human-decision':
      return { kind: 'compare-proposal', label: 'Review proposal', proposalId: str(entry.proposalId) };
    default:
      // An unknown kind still gets an honest action: open the card it is about.
      return { kind: 'focus', label: 'Open card' };
  }
}

/**
 * One row per entry, ordered as the server ordered them. Every row keeps the
 * revision the entry named, even when this tab has never seen that revision: a
 * binding resolved to "unknown" is still a binding, and dropping it would let a
 * superseded pin read as a live request.
 */
export function attentionRows(
  entries: readonly AttentionEntry[],
  cards: readonly Card[],
  revisions: readonly Revision[],
  edges: readonly CausalEdge[],
): AttentionRow[] {
  const index = revisionIndex(revisions);
  return entries.map((entry) => {
    const objectId = str(entry.objectId);
    const revisionId = str(entry.revisionId);
    const pinned = index.get(revisionId) ?? null;
    const head = headOf(revisions, objectId);
    const headRevisionId = head === null ? null : str(head.revisionId);
    // A stale-card entry names the card's own head, so it cannot be superseded.
    // For a review or proposal, a newer head means the pin is history — but only
    // when this tab actually holds the pinned revision to compare against.
    const comparable = entry.kind !== 'stale-card' && pinned !== null && headRevisionId !== null;
    const superseded = comparable && headRevisionId !== revisionId;
    const unconfirmed = entry.kind !== 'stale-card' && pinned === null;
    const card = cardOf(cards, objectId);
    return {
      key: `${entry.kind}:${objectId}:${revisionId}:${'proposalId' in entry ? str(entry.proposalId) : 'reviewId' in entry ? str(entry.reviewId) : str(entry.edgeId)}`,
      kind: entry.kind,
      objectId,
      objectTitle: card?.title ?? objectId,
      objectType: card?.type ?? null,
      revisionId,
      revisionSeq: pinned?.seq ?? null,
      revisionKnown: pinned !== null,
      superseded,
      unconfirmed,
      headRevisionId,
      headSeq: head?.seq ?? null,
      reason: reasonFor(entry, revisions, edges, cards),
      action: actionFor(entry, superseded, unconfirmed),
      entry,
    };
  });
}

/** The one-line summary the header shows, so an empty inbox says so plainly. */
export function attentionSummary(rows: readonly AttentionRow[]): string {
  if (rows.length === 0) return 'nothing needs you';
  const live = rows.filter((row) => !row.superseded && !row.unconfirmed).length;
  const superseded = rows.filter((row) => row.superseded).length;
  const unconfirmed = rows.filter((row) => row.unconfirmed).length;
  const parts = [`${live} live`];
  if (superseded > 0) parts.push(`${superseded} superseded`);
  if (unconfirmed > 0) parts.push(`${unconfirmed} unconfirmed`);
  return parts.join(' · ');
}
