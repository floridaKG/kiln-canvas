import { useState } from 'react';

/**
 * The gate an invite link opens. A code proves the owner invited you; it does not
 * say who you are, so the newcomer types a name and the room derives their badge
 * and colour from it. Nothing is stored until the join succeeds, and the copy says
 * so plainly: the code works once.
 */
export function JoinGate({
  busy,
  error,
  onSubmit,
}: {
  busy: boolean;
  error: string | null;
  onSubmit(displayName: string): void;
}) {
  const [name, setName] = useState('');
  const trimmed = name.trim();
  const ready = trimmed.length >= 2 && !busy;

  return (
    <div className="grid h-full place-items-center bg-paper px-6">
      <form
        className="w-full max-w-[420px] rounded-2xl border border-rule bg-[#fffdf8] p-7 shadow-[0_18px_50px_rgb(27_35_48_/_0.10)]"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onSubmit(trimmed);
        }}
      >
        <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-accent">You were invited</p>
        <h1 className="mt-1.5 font-display text-[26px] font-semibold leading-tight">Join the board</h1>
        <p className="mt-2 text-[12.5px] leading-relaxed text-ink-soft">
          Your name becomes your badge and colour, so teammates can tell whose work is whose. Your
          agent connects under your name too — never the owner's.
        </p>

        <label className="mt-5 block">
          <span className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">
            Your display name
          </span>
          <input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            disabled={busy}
            maxLength={80}
            placeholder="Maya Chen"
            aria-label="Your display name"
            className="mt-1.5 w-full rounded-lg border border-rule bg-white px-3 py-2.5 text-[14px] text-ink outline-none focus:border-ink disabled:opacity-60"
          />
        </label>

        {error !== null ? (
          <p
            className="mt-3 rounded-md bg-danger-soft px-2.5 py-1.5 text-[11.5px] leading-relaxed text-danger"
            role="alert"
          >
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={!ready}
          className="mt-5 w-full rounded-lg bg-ink px-4 py-2.5 text-[13px] font-semibold text-paper transition-colors hover:bg-slate-deep active:bg-ink disabled:opacity-40"
        >
          {busy ? 'Joining…' : 'Join the board'}
        </button>
        <p className="mt-3 text-center font-mono text-[10px] text-ink-faint">
          single-use invite · this browser keeps its own token
        </p>
      </form>
    </div>
  );
}
