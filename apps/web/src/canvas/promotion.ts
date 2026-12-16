import {
  isHumanActor,
  type ActorIdentity,
  type Room,
  type ScopedToken,
  type StaleBaseConflict,
} from '@kiln/protocol';
import { RoomApiError } from '../room/roomApi';
import type { SessionInfo } from '../room/reducer';

/**
 * Whether this client may promote work, and why not when it may not. Promotion is
 * approve/decline/restore/cherry-pick-accept: the server refuses an agent before it
 * even reads scopes, so the UI must not offer a control the server will reject.
 */
export type PromotionGate =
  | { readonly enabled: true }
  | {
      readonly enabled: false;
      /** `human-only` is a different class of refusal from a missing scope. */
      readonly reason: 'no-session' | 'human-only' | 'missing-scope';
      readonly message: string;
    };

/** The scope each promotion act needs; the server checks the same strings. */
export const PROMOTION_SCOPES = {
  approve: 'revision:approve',
  decline: 'revision:decline',
  restore: 'revision:restore',
} as const;

export type PromotionAct = keyof typeof PROMOTION_SCOPES;

function gateFor(actor: ActorIdentity | null, token: ScopedToken | null, act: PromotionAct): PromotionGate {
  if (actor === null || token === null) {
    return { enabled: false, reason: 'no-session', message: 'Join the room to review this card' };
  }
  if (!isHumanActor(actor)) {
    // Named for the reader: the agent is told what it cannot do, not that it failed.
    return {
      enabled: false,
      reason: 'human-only',
      message: 'Only a human can approve, decline or restore. Propose instead.',
    };
  }
  const scope = PROMOTION_SCOPES[act];
  if (!token.scopes.includes(scope)) {
    return { enabled: false, reason: 'missing-scope', message: `This session lacks ${scope}` };
  }
  return { enabled: true };
}

/** Gates one act for the session that is actually connected to this tab. */
export function promotionGate(session: SessionInfo | null, act: PromotionAct): PromotionGate {
  return gateFor(session === null ? null : session.actor, session === null ? null : session.token, act);
}

/**
 * Whether this session may contribute at all (propose, invite, connect an agent).
 *
 * An observer is read-only, and the server refuses every write. The UI asks the
 * same question from the same place — the token's scopes, which the server derived
 * from the membership role — so an observer is never offered a control that would
 * only come back as a 403.
 */
export function canContribute(session: SessionInfo | null): boolean {
  if (session === null) return false;
  if (!isHumanActor(session.actor)) return false;
  return session.token.scopes.includes('object:write') && session.token.scopes.includes('revision:propose');
}

/**
 * Whether this session is the room's owner. Ownership is room state
 * (`ownerSponsorId`), not a token scope: a member carries the same scopes as the
 * owner, so the scope list cannot tell them apart.
 */
export function isRoomOwner(session: SessionInfo | null, room: Room | null): boolean {
  if (session === null || room === null) return false;
  if (!isHumanActor(session.actor)) return false;
  return String(session.actor.sponsorId) === String(room.ownerSponsorId);
}

/** Whether this session may mint an invite: growing the room is the owner's act. */
export function canInvite(session: SessionInfo | null): boolean {
  // The server's gate is `requireOwner`; the closest honest client signal is that
  // the session is the room owner acting as a human.
  return session !== null && isHumanActor(session.actor) && session.token.scopes.includes('merge:approve');
}

/**
 * The 409 the room sends when a promotion names a base that has since moved. Both
 * the message and the two revisions come from the server, so the UI can show what
 * happened instead of asking the human to try again and hope.
 */
export function staleConflictOf(error: unknown): StaleBaseConflict | null {
  if (!(error instanceof RoomApiError)) return null;
  if (error.status !== 409) return null;
  return error.conflict;
}

export type ActOutcome<T> =
  | { readonly kind: 'done'; readonly view: T }
  | {
      readonly kind: 'stale';
      /** The comparison refetched after the refusal: what the human now sees. */
      readonly view: T;
      readonly conflict: StaleBaseConflict;
    };

export interface ActWithRecompareInput<T> {
  /** The comparison currently on screen. */
  readonly view: T;
  /** The promotion to attempt; it must be the server's call, never a local write. */
  act(): Promise<void>;
  /** Re-reads the comparison from the authority. */
  reload(): Promise<T>;
}

/**
 * Attempts a promotion and, when the room says the base moved, refetches the
 * comparison and reports the conflict instead of retrying blind. A retry against a
 * stale base is what a human never asked for: they asked to see what changed.
 */
export async function actWithRecompare<T>(input: ActWithRecompareInput<T>): Promise<ActOutcome<T>> {
  try {
    await input.act();
    return { kind: 'done', view: input.view };
  } catch (error) {
    const conflict = staleConflictOf(error);
    if (conflict === null) throw error;
    const view = await input.reload();
    return { kind: 'stale', view, conflict };
  }
}

/** The two revisions a 409 names, for the modal's copy. */
export interface StaleSides {
  baseRevisionId: string;
  currentRevisionId: string;
}

/** Which side of a stale conflict a revision id is, for the modal's copy. */
export function staleSides(conflict: StaleBaseConflict): StaleSides {
  return {
    baseRevisionId: conflict.baseRevisionId,
    currentRevisionId: conflict.currentRevisionId,
  };
}
