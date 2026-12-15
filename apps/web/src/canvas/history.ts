import type { Revision } from '@kiln/protocol';
import type { CardHistory } from '../room/roomApi';

/**
 * One row of the History timeline: a landed revision and whether restoring it is
 * a no-op (it is already the head) or a real append.
 */
export interface HistoryRow {
  revision: Revision;
  /** `1` is the root; the chain is append-only, so seq is the timeline position. */
  seq: number;
  isHead: boolean;
  /** Restoring the head would append an identical payload, so the button is inert. */
  restorable: boolean;
  /** A one-line summary of what this revision is, for the row's second line. */
  summary: string;
}

/**
 * Projects a card's chain into timeline rows. Every row comes from a revision the
 * authority returned; the head is named by the response, not re-derived from seq,
 * so a client cannot disagree with the server about what is current.
 */
export function historyRows(history: CardHistory): HistoryRow[] {
  const head = history.headRevisionId;
  return [...history.revisions]
    .sort((a, b) => a.seq - b.seq)
    .map((revision) => {
      const isHead = revision.revisionId === head;
      return {
        revision,
        seq: revision.seq,
        isHead,
        // A restore names the head it must still be appended to, so a chain with no
        // head has nothing restorable however many revisions it lists.
        restorable: head !== null && !isHead,
        summary: revisionSummary(revision),
      };
    });
}

/**
 * A short, factual description of a revision. It names the card type and the
 * author kind, never a score or a check result: those live on the check run.
 */
export function revisionSummary(revision: Revision): string {
  const author = revision.author.kind === 'human' ? 'human' : 'agent';
  const payload = revision.payload;
  const size =
    payload.type === 'prototype'
      ? `${payload.source.html.length + payload.source.css.length + payload.source.js.length} chars of source`
      : payload.type === 'brief'
        ? `${payload.goals.length + payload.constraints.length + payload.openQuestions.length} checklist items`
        : `${payload.rows.length} task rows`;
  return `${payload.type} · ${size} · by ${author}`;
}

/** The revision a restore must be based on: the head the response named. */
export function restoreBase(history: CardHistory): string | null {
  return history.headRevisionId;
}

/**
 * Why a restore cannot be offered, or null when it can. Restoring the head is
 * refused here rather than sent, because the server would append a duplicate
 * revision and the timeline would grow without the card changing.
 */
export function restoreBlocker(history: CardHistory, revision: Revision): string | null {
  if (history.headRevisionId === null) return 'this card has no revisions yet';
  if (history.headRevisionId === revision.revisionId) return 'this revision is already the head';
  if (!history.revisions.some((entry) => entry.revisionId === revision.revisionId)) {
    return 'this revision is not part of the card history';
  }
  return null;
}
