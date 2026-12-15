import { useState } from 'react';
import type { ScopedToken } from '@kiln/protocol';
import { cn } from '../lib/cn';

export interface AgentTokenFixture {
  token: ScopedToken;
  /** Shown once, the way a real bearer token is. */
  bearer: string;
}

/**
 * "Connect My Agent". It shows the exact MCP endpoint, the scopes the token will
 * carry, and the copyable bearer once issued.
 *
 * Minting is the Connect action's job, and that action is not wired yet. Until it
 * is, this dialog says so: a page load must not leave a live agent token behind, so
 * the honest state is "not connected", never a token nobody asked for.
 */
export function ConnectAgentModal({
  token,
  mcpUrl,
  busy = false,
  error = null,
  onClose,
}: {
  token: AgentTokenFixture | null;
  mcpUrl: string;
  busy?: boolean;
  error?: string | null;
  onClose(): void;
}) {
  const [copied, setCopied] = useState<'token' | 'command' | null>(null);

  const copy = async (value: string, which: 'token' | 'command') => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(which);
      window.setTimeout(() => setCopied(null), 1600);
    } catch {
      setCopied(null);
    }
  };

  const command = `npx @kiln/mcp --url ${mcpUrl} --token ${token?.bearer ?? '<token>'}`;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="connect-agent-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-rule-soft px-6 py-5">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-accent">
              Bring your own agent
            </p>
            <h2 id="connect-agent-title" className="mt-1 font-display text-[22px] font-semibold leading-tight">
              Connect my agent
            </h2>
            <p className="mt-1.5 max-w-[46ch] text-[12.5px] leading-relaxed text-ink-soft">
              Your agent joins this room as a scoped guest. It can read the board, move cards and
              propose revisions — it can never approve or promote them. Only you can do that.
              {token === null ? ' No agent is connected yet: a token is minted only when you ask for one.' : ''}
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
              Endpoint
            </h3>
            <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-rule bg-paper px-3 py-2">
              <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink">{mcpUrl}</code>
              <button
                type="button"
                onClick={() => copy(mcpUrl, 'command')}
                className="rounded-md border border-rule bg-white px-2 py-1 text-[10.5px] font-semibold text-ink-soft hover:border-ink-faint"
              >
                {copied === 'command' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="mt-1 text-[11px] text-ink-faint">
              Streamable HTTP MCP. The stdio adapter ships as <code className="font-mono">@kiln/mcp</code>.
            </p>
          </section>

          <section>
            <h3 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">
              Scopes on this token
            </h3>
            <ul className="mt-1.5 grid grid-cols-2 gap-1.5">
              {(token?.token.scopes ?? []).map((scope) => {
                const humanOnly = scope === 'revision:approve' || scope === 'revision:decline' || scope === 'merge:approve';
                return (
                  <li
                    key={scope}
                    className={cn(
                      'flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-[10.5px]',
                      humanOnly
                        ? 'border-rule bg-paper-deep text-ink-faint'
                        : 'border-rule bg-white text-ink-soft',
                    )}
                  >
                    <span className={cn('size-1.5 rounded-full', humanOnly ? 'bg-ink-faint' : 'bg-ok')} />
                    {scope}
                    {humanOnly ? <span className="ml-auto text-[9px] uppercase">human only</span> : null}
                  </li>
                );
              })}
            </ul>
            <p className="mt-2 rounded-md bg-accent-soft px-2.5 py-1.5 text-[11px] leading-relaxed text-accent">
              Promotion is refused before any scope is read, so no token can grant it.
            </p>
          </section>

          <section>
            <h3 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">
              Bearer token
            </h3>
            <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-rule bg-paper px-3 py-2">
              <code className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink-soft">
                {busy ? 'minting…' : (token?.bearer ?? 'not connected')}
              </code>
              <button
                type="button"
                disabled={token === null}
                onClick={() => token !== null && copy(token.bearer, 'token')}
                className="rounded-md border border-rule bg-white px-2 py-1 text-[10.5px] font-semibold text-ink-soft hover:border-ink-faint disabled:opacity-40"
              >
                {copied === 'token' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="mt-1 text-[11px] text-ink-faint">
              {token === null
                ? 'No agent is connected. Nothing was minted when this page loaded.'
                : 'Shown once. Rotate it any time from this dialog; the old token stops immediately.'}
            </p>
            {error !== null ? (
              <p className="mt-1.5 rounded-md bg-danger-soft px-2.5 py-1.5 text-[11px] leading-relaxed text-danger">
                {error}
              </p>
            ) : null}
          </section>

          <section>
            <h3 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">
              Run it
            </h3>
            <div className="mt-1.5 flex items-start gap-2 rounded-lg bg-slate-deep px-3 py-2.5">
              <code className="min-w-0 flex-1 overflow-x-auto whitespace-pre font-mono text-[11px] leading-relaxed text-paper">
                {command}
              </code>
              <button
                type="button"
                onClick={() => copy(command, 'command')}
                className="rounded-md border border-white/20 px-2 py-1 text-[10.5px] font-semibold text-paper/90 hover:border-white/40"
              >
                {copied === 'command' ? 'Copied' : 'Copy'}
              </button>
            </div>
          </section>
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-rule-soft bg-[#fbf8f1] px-6 py-3.5">
          <span className="font-mono text-[10px] text-ink-faint">
            token expires {token === null ? '—' : new Date(token.token.expiresAt).toLocaleTimeString()}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-ink px-4 py-2 text-[12px] font-semibold text-paper hover:bg-slate-deep"
          >
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
