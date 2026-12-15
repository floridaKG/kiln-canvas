import { canInvite } from '../canvas/promotion';
import type { SessionInfo } from '../room/reducer';

/**
 * The header control that mints an invite link. Growing the room is the owner's
 * act, so anyone else is offered nothing: a disabled button still announces an
 * act the server refuses.
 */
export function InviteButton({
  session,
  roomReady,
  onOpen,
}: {
  session: SessionInfo | null;
  /** False while this tab has no room to mint against yet. */
  roomReady: boolean;
  onOpen(): void;
}) {
  if (!canInvite(session)) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={!roomReady}
      title="Mint a single-use code and copy a link that carries it"
      className="rounded-lg border border-rule bg-white px-3 py-1.5 text-[11.5px] font-semibold text-ink-soft transition-colors hover:border-ink-faint hover:bg-paper active:bg-paper-deep disabled:opacity-40"
    >
      Invite teammate
    </button>
  );
}
