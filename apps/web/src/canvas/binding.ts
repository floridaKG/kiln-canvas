import type { Card, Revision } from '@kiln/protocol';

/**
 * What the next proposal, comment, review or trial is bound to. A binding is
 * explicit state, never re-derived at send time: the UI shows it before sending,
 * and a stale binding is surfaced rather than silently swapped for a newer head.
 */
export interface SelectionBinding {
  objectId: string;
  /** Revision the binding was made against, when one existed at bind time. */
  revisionId: string | null;
  revisionSeq: number | null;
  cardType: Card['type'];
  title: string;
}

export type BindingStatus =
  | { state: 'none' }
  | { state: 'bound'; binding: SelectionBinding; head: Revision | null; stale: false }
  | { state: 'stale'; binding: SelectionBinding; head: Revision | null; stale: true };

export function headOf(revisions: readonly Revision[], objectId: string): Revision | null {
  return revisions
    .filter((revision) => revision.objectId === objectId)
    .reduce<Revision | null>(
      (head, revision) => (head === null || revision.seq > head.seq ? revision : head),
      null,
    );
}

/** Binds the current selection to its head revision at the moment of selection. */
export function bindSelection(
  card: Card | null,
  revisions: readonly Revision[],
): SelectionBinding | null {
  if (card === null) return null;
  const head = headOf(revisions, card.id);
  return {
    objectId: card.id,
    revisionId: head?.revisionId ?? null,
    revisionSeq: head?.seq ?? null,
    cardType: card.type,
    title: card.title,
  };
}

/**
 * Compares the binding against the room's current head. A newer head means the
 * action would land on a base the human never looked at, so the binding is
 * reported stale and the UI must ask before reusing it.
 */
export function bindingStatus(
  binding: SelectionBinding | null,
  revisions: readonly Revision[],
): BindingStatus {
  if (binding === null) return { state: 'none' };
  const head = headOf(revisions, binding.objectId);
  const stale = binding.revisionId !== null && head !== null && head.revisionId !== binding.revisionId;
  return stale
    ? { state: 'stale', binding, head, stale: true }
    : { state: 'bound', binding, head, stale: false };
}

const TYPE_LABEL: Record<Card['type'], string> = {
  brief: 'Brief',
  prototype: 'Prototype',
  tasks: 'Tasks',
};

/**
 * One line the user reads before sending, e.g. `proposing against Prototype · rev 3`.
 * It names the card type, the revision and any staleness in the same sentence.
 */
export function bindingSentence(verb: string, status: BindingStatus): string {
  if (status.state === 'none') return `${verb} against nothing selected`;
  const label = TYPE_LABEL[status.binding.cardType];
  const revision = status.binding.revisionSeq === null ? 'no revision' : `rev ${status.binding.revisionSeq}`;
  const base = `${verb} against ${label} · ${revision}`;
  if (status.state === 'stale') {
    const headSeq = status.head?.seq ?? null;
    return `${base} — stale, head is now ${headSeq === null ? 'gone' : `rev ${headSeq}`}`;
  }
  return base;
}

/** True when the action may be sent without re-confirming the binding. */
export function bindingIsSendable(status: BindingStatus): boolean {
  return status.state === 'bound';
}
