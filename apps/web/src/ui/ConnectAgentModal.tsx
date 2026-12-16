import { useRef, useState } from 'react';
import type { ScopedToken, Sponsor } from '@kiln/protocol';
import {
  defaultPresetId,
  offeredPresets,
  type AgentPresetId,
  type OfferedPreset,
} from '../room/agentConnect';
import { SNIPPET_CLIENTS, type SnippetClientId } from '../room/agentSnippets';
import type { ConnectedAgentRow } from '../room/agents';
import { agentLabelFor } from '../room/session';
import { useDialogFocus } from '../lib/useDialogFocus';
import { EmptyState, LoadingState } from './states';
import { cn } from '../lib/cn';

export interface AgentTokenFixture {
  token: ScopedToken;
  /** Shown once, the way a real bearer token is. */
  bearer: string;
}

export interface ConnectAgentModalProps {
  /** The signed-in human: their name labels the agent, their role caps its scopes. */
  sponsor: Sponsor;
  /** This session's own scopes, which the agent's token may never exceed. */
  humanScopes: readonly string[];
  mcpUrl: string;
  token: AgentTokenFixture | null;
  busy: boolean;
  error: string | null;
  /** What the authority says is connected; null while it is being read. */
  agents: ConnectedAgentRow[] | null;
  agentsError: string | null;
  /**
   * False when the signed-in sponsor is already known not to be the room owner:
   * the list route is owner-only, so it is not called and no 403 is logged.
   */
  canListAgents?: boolean;
  revoking: string | null;
  onConnect(input: { label: string; presetId: AgentPresetId }): void;
  onRevoke(agentSessionId: string): void;
  onReloadAgents(): void;
  onClose(): void;
}

/**
 * "Connect My Agent", in the order a person actually works through it: name the
 * agent and pick what it may do, confirm, then copy the snippet for the client
 * they use.
 *
 * Nothing is minted until the Confirm click: this component holds no token route
 * and receives no bearer until the human has asked for one. The bearer is shown
 * once, in the header of every snippet and in the copy box, and never inside a
 * URL — the snippets carry it as an Authorization header.
 */
export function ConnectAgentModal({
  sponsor,
  humanScopes,
  mcpUrl,
  token,
  busy,
  error,
  agents,
  agentsError,
  canListAgents = true,
  revoking,
  onConnect,
  onRevoke,
  onReloadAgents,
  onClose,
}: ConnectAgentModalProps) {
  const offered = offeredPresets(humanScopes);
  const [label, setLabel] = useState(() => agentLabelFor(sponsor.displayName));
  const [presetId, setPresetId] = useState<AgentPresetId>(() => defaultPresetId(offered));
  const [client, setClient] = useState<SnippetClientId>('claude-code');
  const [copied, setCopied] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(panelRef, onClose);

  const copy = async (value: string, which: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(which);
      window.setTimeout(() => setCopied(null), 1600);
    } catch {
      setCopied(null);
    }
  };

  const activeClient = SNIPPET_CLIENTS.find((candidate) => candidate.id === client) ?? SNIPPET_CLIENTS[0];
  const snippet = activeClient?.snippet(mcpUrl, token?.bearer ?? '<token>') ?? '';
  const chosen = offered.find((candidate) => candidate.id === presetId) ?? null;
  const canConfirm = !busy && label.trim().length > 0 && chosen !== null && chosen.enabled;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={panelRef}
        className="modal-panel max-h-[88vh] overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-labelledby="connect-agent-title"
        tabIndex={-1}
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
            <p className="mt-1.5 max-w-[52ch] text-[12.5px] leading-relaxed text-ink-soft">
              Your agent joins this room as a scoped guest acting for you. It can read, propose and —
              if you allow it — write its own cards. It can never approve or promote: only you can.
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
          {token === null ? (
            <section aria-label="Connect an agent">
              <h3 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">
                Name it
              </h3>
              <label className="mt-1.5 block">
                <span className="sr-only">Agent label</span>
                <input
                  type="text"
                  value={label}
                  maxLength={80}
                  disabled={busy}
                  onChange={(event) => setLabel(event.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-rule bg-white px-3 py-2 font-mono text-[12px] text-ink outline-none focus:border-ink-faint"
                />
              </label>
              <p className="mt-1 text-[11px] text-ink-faint">
                Defaults to your own name, so the board says whose agent is acting.
              </p>

              <h3 className="mt-4 font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">
                What it may do
              </h3>
              <div className="mt-1.5 grid gap-1.5" role="radiogroup" aria-label="Agent scope preset">
                {offered.map((preset) => (
                  <PresetOption
                    key={preset.id}
                    preset={preset}
                    checked={presetId === preset.id}
                    disabled={busy || !preset.enabled}
                    onSelect={() => setPresetId(preset.id)}
                  />
                ))}
              </div>
              <p className="mt-2 rounded-md bg-accent-soft px-2.5 py-1.5 text-[11px] leading-relaxed text-accent">
                No preset grants approval. Promotion is refused before any scope is read.
              </p>

              {error !== null ? (
                <p className="mt-2 rounded-md bg-danger-soft px-2.5 py-1.5 text-[11px] leading-relaxed text-danger">
                  {error}
                </p>
              ) : null}

              <button
                type="button"
                onClick={() => onConnect({ label: label.trim(), presetId })}
                disabled={!canConfirm}
                className="mt-3 w-full rounded-lg bg-ink px-4 py-2.5 text-[12.5px] font-semibold text-paper hover:bg-slate-deep disabled:opacity-40"
              >
                {busy ? 'Minting…' : 'Connect this agent'}
              </button>
              <p className="mt-1.5 text-center text-[10.5px] text-ink-faint">
                A token is minted only when you click. Opening this dialog mints nothing.
              </p>
            </section>
          ) : (
            <>
              <section>
                <h3 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">
                  Bearer token
                </h3>
                <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-rule bg-paper px-3 py-2">
                  <code
                    data-testid="agent-bearer"
                    className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-ink-soft"
                  >
                    {token.bearer}
                  </code>
                  <button
                    type="button"
                    onClick={() => void copy(token.bearer, 'bearer')}
                    className="rounded-md border border-rule bg-white px-2 py-1 text-[10.5px] font-semibold text-ink-soft hover:border-ink-faint"
                  >
                    {copied === 'bearer' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <p className="mt-1 text-[11px] text-ink-faint">
                  Shown once. It is sent as an <code className="font-mono">Authorization: Bearer</code>{' '}
                  header, never as part of the URL. Revoke it below at any time.
                </p>
              </section>

              <section>
                <div className="flex items-baseline justify-between">
                  <h3 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">
                    Paste it into your client
                  </h3>
                  <span className="font-mono text-[10px] text-ink-faint">
                    {token.token.scopes.length} scopes · expires{' '}
                    {new Date(token.token.expiresAt).toLocaleTimeString()}
                  </span>
                </div>
                <div className="mt-1.5 flex gap-1.5" role="tablist" aria-label="MCP client">
                  {SNIPPET_CLIENTS.map((candidate) => (
                    <button
                      key={candidate.id}
                      type="button"
                      role="tab"
                      aria-selected={candidate.id === client}
                      onClick={() => setClient(candidate.id)}
                      className={cn(
                        'rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors',
                        candidate.id === client
                          ? 'border-ink bg-white text-ink'
                          : 'border-rule bg-paper text-ink-soft hover:border-ink-faint',
                      )}
                    >
                      {candidate.title}
                    </button>
                  ))}
                </div>
                <div className="mt-1.5 rounded-lg bg-slate-deep px-3 py-2.5">
                  <div className="flex items-start gap-2">
                    <code
                      data-testid="agent-snippet"
                      className="min-w-0 flex-1 overflow-x-auto whitespace-pre font-mono text-[11px] leading-relaxed text-paper"
                    >
                      {snippet}
                    </code>
                    <button
                      type="button"
                      onClick={() => void copy(snippet, 'snippet')}
                      className="shrink-0 rounded-md border border-white/20 px-2 py-1 text-[10.5px] font-semibold text-paper/90 hover:border-white/40"
                    >
                      {copied === 'snippet' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
                <p className="mt-1 text-[11px] text-ink-faint">{activeClient?.where}</p>
                <p className="mt-1 text-[11px] text-ink-faint">
                  Endpoint: <code className="font-mono">{mcpUrl}</code> · Streamable HTTP. There is no
                  published stdio package, so none is offered.
                </p>
              </section>
            </>
          )}

          <section>
            <div className="flex items-baseline justify-between">
              <h3 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">
                Connected agents
              </h3>
              {canListAgents ? (
                <button
                  type="button"
                  onClick={onReloadAgents}
                  className="font-mono text-[10px] text-ink-faint underline decoration-rule hover:text-ink"
                >
                  refresh
                </button>
              ) : null}
            </div>
            {agentsError !== null && (agents === null || agents.length === 0) ? (
              // The route is the owner's. A refusal is reported as one, never as an
              // empty panel that would read as "nobody is connected".
              <p
                className="mt-1.5 rounded-md bg-danger-soft px-2.5 py-1.5 text-[11px] leading-relaxed text-danger"
                role="alert"
                data-agents-error="true"
              >
                {agentsError}
              </p>
            ) : !canListAgents ? (
              // A member or observer already knows the route is not theirs, so no
              // request is made and no 403 lands in the console.
              <p
                className="mt-1.5 rounded-md bg-paper-deep px-2.5 py-1.5 text-[11px] leading-relaxed text-ink-soft"
                data-agents-owner-only="true"
              >
                Only the room owner can view and revoke connected agents.
              </p>
            ) : agents === null ? (
              <LoadingState className="mt-1.5" label="Reading the room's agents" rows={2} />
            ) : agents.length === 0 ? (
              <EmptyState
                className="mt-1.5"
                title="No agent is connected to this room."
                body="Name one above and confirm; the token is minted on that click, never on page load."
              />
            ) : (
              <ul className="mt-1.5 space-y-1.5">
                {agents.map((agent) => (
                  <li
                    key={agent.agentSessionId}
                    data-agent-row={agent.agentSessionId}
                    className="flex items-start gap-2 rounded-lg border border-rule-soft bg-white px-3 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12px] font-semibold text-ink">{agent.label}</p>
                      <p className="font-mono text-[9.5px] text-ink-faint">
                        for {agent.sponsor.displayName} ·{' '}
                        {agent.scopes.length === 0 ? 'no live scopes' : agent.scopes.join(' ')}
                      </p>
                      <p className="font-mono text-[9.5px] text-ink-faint">
                        {agent.active
                          ? `expires ${agent.expiresAt === null ? '—' : new Date(agent.expiresAt).toLocaleString()}`
                          : 'revoked or expired'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRevoke(agent.agentSessionId)}
                      disabled={revoking !== null || !agent.active}
                      title={agent.active ? 'Delete this agent’s tokens' : 'Nothing live to revoke'}
                      className="shrink-0 rounded-md border border-rule px-2 py-1 text-[10.5px] font-semibold text-ink-soft hover:border-danger hover:text-danger disabled:opacity-40"
                    >
                      {revoking === agent.agentSessionId ? 'Revoking…' : 'Revoke'}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {agentsError !== null && agents !== null && agents.length > 0 ? (
              <p
                className="mt-1.5 rounded-md bg-danger-soft px-2.5 py-1.5 text-[11px] text-danger"
                role="alert"
                data-agents-error="true"
              >
                {agentsError}
              </p>
            ) : null}
            {canListAgents ? (
              <p className="mt-1.5 text-[10.5px] text-ink-faint">
                Only the room owner can see and revoke agents here. A revoked agent’s next call is
                refused.
              </p>
            ) : null}
          </section>
        </div>

        <footer className="flex items-center justify-end gap-3 border-t border-rule-soft bg-[#fbf8f1] px-6 py-3.5">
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

function PresetOption({
  preset,
  checked,
  disabled,
  onSelect,
}: {
  preset: OfferedPreset;
  checked: boolean;
  disabled: boolean;
  onSelect(): void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'rounded-lg border px-3 py-2 text-left transition-colors disabled:opacity-50',
        checked ? 'border-ink bg-white' : 'border-rule bg-paper hover:border-ink-faint',
      )}
    >
      <span className="flex items-center gap-1.5 text-[12px] font-semibold text-ink">
        <span
          className={cn(
            'grid size-3.5 place-items-center rounded-full border',
            checked ? 'border-ink' : 'border-ink-faint',
          )}
          aria-hidden="true"
        >
          {checked ? <span className="size-1.5 rounded-full bg-ink" /> : null}
        </span>
        {preset.title}
        {preset.enabled ? null : (
          <span className="ml-auto font-mono text-[9px] uppercase tracking-[0.1em] text-ink-faint">
            your role cannot grant this
          </span>
        )}
      </span>
      <span className="mt-0.5 block pl-5 text-[11px] leading-relaxed text-ink-soft">{preset.body}</span>
      <span className="mt-0.5 block pl-5 font-mono text-[9.5px] text-ink-faint">
        {preset.scopes.join(' · ')}
      </span>
    </button>
  );
}
