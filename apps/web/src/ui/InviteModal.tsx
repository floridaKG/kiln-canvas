import { useRef, useState } from 'react';
import { cn } from '../lib/cn';
import { useDialogFocus } from '../lib/useDialogFocus';
import type { InviteRole } from '../room/session';

export interface InviteOutcome {
  link: string;
  role: InviteRole;
  expiresAt: string;
}

/**
 * "Invite teammate": the owner picks what the link confers, the room mints a
 * single-use code, and what is copied is a link carrying that code. The owner's
 * bearer is never part of it, so opening the link cannot make anyone the owner.
 */
export function InviteModal({
  roomName,
  busy,
  error,
  invite,
  onInvite,
  onClose,
}: {
  roomName: string;
  busy: boolean;
  error: string | null;
  invite: InviteOutcome | null;
  onInvite(role: InviteRole): void;
  onClose(): void;
}) {
  const [role, setRole] = useState<InviteRole>('member');
  const [copied, setCopied] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(panelRef, onClose);

  const copy = async () => {
    if (invite === null) return;
    try {
      await navigator.clipboard.writeText(invite.link);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={panelRef}
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-rule-soft px-6 py-5">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-accent">Collaborators</p>
            <h2 id="invite-title" className="mt-1 font-display text-[22px] font-semibold leading-tight">
              Invite a teammate
            </h2>
            <p className="mt-1.5 max-w-[46ch] text-[12.5px] leading-relaxed text-ink-soft">
              They open the link, type their name, and join {roomName} as themselves — their own badge,
              their own agent. The link works once and carries no token.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid size-8 place-items-center rounded-full border border-rule text-ink-faint transition-colors hover:border-ink-faint hover:text-ink"
          >
            ✕
          </button>
        </header>

        <div className="space-y-5 px-6 py-5">
          <section>
            <h3 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">
              What the link lets them do
            </h3>
            <div className="mt-1.5 grid grid-cols-2 gap-2" role="radiogroup" aria-label="Invite role">
              {(
                [
                  { value: 'member' as const, title: 'Member', body: 'Read the board, propose, review, approve their own cards.' },
                  { value: 'observer' as const, title: 'Observer', body: 'Read-only. Sees the board; every write is refused.' },
                ] as const
              ).map((option) => (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={role === option.value}
                  onClick={() => setRole(option.value)}
                  disabled={busy || invite !== null}
                  className={cn(
                    'rounded-lg border px-3 py-2.5 text-left transition-colors disabled:opacity-60',
                    role === option.value
                      ? 'border-ink bg-white shadow-[0_1px_0_rgb(27_35_48_/_0.06)]'
                      : 'border-rule bg-paper hover:border-ink-faint',
                  )}
                >
                  <span className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
                    <span
                      className={cn(
                        'grid size-3.5 place-items-center rounded-full border',
                        role === option.value ? 'border-ink' : 'border-ink-faint',
                      )}
                      aria-hidden="true"
                    >
                      {role === option.value ? <span className="size-1.5 rounded-full bg-ink" /> : null}
                    </span>
                    {option.title}
                  </span>
                  <span className="mt-1 block text-[11px] leading-relaxed text-ink-soft">{option.body}</span>
                </button>
              ))}
            </div>
          </section>

          <section>
            <h3 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">Invite link</h3>
            <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-rule bg-paper px-3 py-2">
              <code
                className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink"
                data-invite-link={invite === null ? undefined : invite.link}
              >
                {invite?.link ?? 'Create a link to copy it'}
              </code>
              <button
                type="button"
                onClick={() => void copy()}
                disabled={invite === null}
                className="rounded-md border border-rule bg-white px-2 py-1 text-[10.5px] font-semibold text-ink-soft hover:border-ink-faint disabled:opacity-40"
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="mt-1 text-[11px] text-ink-faint">
              {invite === null
                ? 'The code is minted when you create the link, and is spent by the first person who joins.'
                : `Single-use · expires ${new Date(invite.expiresAt).toLocaleString()} · carries no token`}
            </p>
          </section>

          {error !== null ? (
            <p className="rounded-md bg-danger-soft px-2.5 py-1.5 text-[11px] leading-relaxed text-danger">{error}</p>
          ) : null}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-rule-soft bg-[#fbf8f1] px-6 py-3.5">
          <span className="font-mono text-[10px] text-ink-faint">never the owner's token</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-rule bg-white px-3.5 py-2 text-[12px] font-semibold text-ink-soft hover:border-ink-faint"
            >
              Done
            </button>
            <button
              type="button"
              onClick={() => onInvite(role)}
              disabled={busy || invite !== null}
              className="rounded-lg bg-ink px-4 py-2 text-[12px] font-semibold text-paper hover:bg-slate-deep disabled:opacity-40"
            >
              {busy ? 'Creating…' : invite === null ? 'Create link' : 'Link ready'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
