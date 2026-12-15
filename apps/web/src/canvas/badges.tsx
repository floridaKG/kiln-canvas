import type { ActorIdentity, CheckResult, LiveCheck } from '@kiln/protocol';
import { cn } from '../lib/cn';
import { attributionText, type Attribution, type PresenceGroup } from './attribution';

export function sponsorInitials(displayName: string): string {
  return displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export function ActorChip({
  actor,
  displayName,
  color,
  compact = false,
}: {
  actor: ActorIdentity;
  displayName: string;
  color: string;
  compact?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] text-ink-soft">
      <span
        className="grid size-[18px] place-items-center rounded-full text-[8.5px] font-semibold text-white"
        style={{ backgroundColor: color }}
        aria-hidden="true"
      >
        {sponsorInitials(displayName)}
      </span>
      {compact ? null : <span className="truncate max-w-[120px]">{displayName}</span>}
      {actor.kind === 'agent' ? (
        <span className="rounded-sm border border-rule px-1 py-px font-mono text-[9px] uppercase tracking-wide text-ink-faint">
          agent
        </span>
      ) : null}
    </span>
  );
}

const CHECK_TONE: Record<CheckResult['status'], { pill: string; dot: string; label: string }> = {
  passed: { pill: 'bg-ok-soft text-ok', dot: 'bg-ok', label: 'pass' },
  failed: { pill: 'bg-danger-soft text-danger', dot: 'bg-danger', label: 'fail' },
  errored: { pill: 'bg-danger-soft text-danger', dot: 'bg-danger', label: 'error' },
  skipped: { pill: 'bg-paper-deep text-ink-faint', dot: 'bg-ink-faint', label: 'skip' },
};

export function CheckPill({
  check,
  result,
  pending = false,
}: {
  check: LiveCheck;
  result: CheckResult | undefined;
  pending?: boolean;
}) {
  const status = result?.status;
  const tone = status === undefined ? undefined : CHECK_TONE[status];
  return (
    <span
      className={cn('check-pill', tone?.pill ?? 'bg-paper-deep text-ink-faint')}
      title={check.label}
    >
      <span className={cn('check-dot', tone?.dot ?? (pending ? 'bg-warn animate-pulse' : 'bg-ink-faint'))} />
      <span className="max-w-[190px] truncate">{check.label}</span>
      <span className="font-mono text-[9.5px] uppercase tracking-wider opacity-70">
        {pending ? 'run' : (tone?.label ?? '—')}
      </span>
    </span>
  );
}

export function CheckSummary({ results }: { results: readonly CheckResult[] }) {
  const passed = results.filter((result) => result.status === 'passed').length;
  const failed = results.filter(
    (result) => result.status === 'failed' || result.status === 'errored',
  ).length;
  const total = results.length;
  const ok = failed === 0 && total > 0;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold',
        ok ? 'bg-ok-soft text-ok' : 'bg-danger-soft text-danger',
      )}
      title={`${passed}/${total} checks passing`}
    >
      <span className={cn('check-dot', ok ? 'bg-ok' : 'bg-danger')} />
      {ok ? 'Checks green' : `${failed} failing`}
      <span className="font-mono text-[9.5px] font-normal opacity-70">
        {passed}/{total}
      </span>
    </span>
  );
}

export function StaleBadge({ reason }: { reason?: string | null }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-warn-soft px-2 py-0.5 text-[10.5px] font-semibold text-warn"
      title={reason ?? 'this card is downstream of something that moved'}
      data-stale="true"
    >
      <span className="size-1.5 rounded-full bg-warn" />
      stale
    </span>
  );
}

/**
 * The stale surface on a card: the badge, the reason in the server's own terms, and
 * the one-click forward ripple. The action is hidden for an observer, because the
 * server refuses their write; the reason still shows, because the staleness is real
 * whether or not this reader may repair it.
 */
export function StaleNotice({
  reason,
  busy,
  error,
  canRipple,
  onRipple,
}: {
  reason: string | null;
  busy: boolean;
  error: string | null;
  canRipple: boolean;
  onRipple(): void;
}) {
  return (
    <div
      className="border-b border-rule-soft bg-warn-soft/50 px-3 py-1.5"
      data-stale-notice="true"
    >
      <div className="flex items-start gap-2">
        <StaleBadge reason={reason} />
        <p className="min-w-0 flex-1 text-[10.5px] leading-snug text-warn">
          {reason ?? 'an upstream card moved since this one was reconciled'}
        </p>
        {canRipple ? (
          <button
            type="button"
            onClick={onRipple}
            disabled={busy}
            title="Draft the ripple proposal the authority will pin to this card's edge"
            className="flex-none rounded border border-warn/40 bg-[#fffdf8] px-1.5 py-0.5 text-[10px] font-semibold text-warn transition-colors hover:border-warn disabled:opacity-50"
            data-ripple-action="forward"
          >
            {busy ? 'drafting…' : 'Ripple forward'}
          </button>
        ) : null}
      </div>
      {error === null ? null : (
        <p className="mt-1 text-[10px] leading-snug text-danger" data-ripple-error="true">
          {error}
        </p>
      )}
    </div>
  );
}


export function CardTypeBadge({ type }: { type: 'brief' | 'prototype' | 'tasks' }) {
  const label = type === 'brief' ? 'Brief' : type === 'prototype' ? 'Prototype' : 'Tasks';
  return (
    <span className="rounded-sm border border-rule bg-paper px-1.5 py-px font-mono text-[9.5px] uppercase tracking-[0.12em] text-ink-faint">
      {label}
    </span>
  );
}

/**
 * Attribution for one action. A human is their sponsor. An agent is its sponsor
 * with a named session marker, so an agent's work never reads as the human's own
 * and two sponsors' agents can never be confused.
 */
export function AttributionChip({
  attribution,
  compact = false,
  className,
}: {
  attribution: Attribution;
  compact?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn('inline-flex min-w-0 items-center gap-1.5 text-[11px]', className)}
      title={attributionText(attribution)}
      data-attribution={attribution.kind}
      data-agent-session={attribution.agentSessionId ?? undefined}
    >
      <span
        className="grid size-[18px] flex-none place-items-center rounded-full text-[8.5px] font-semibold text-white"
        style={{ backgroundColor: attribution.color }}
        aria-hidden="true"
      >
        {attribution.initials}
      </span>
      {compact ? null : (
        <span className="truncate max-w-[120px] text-ink-soft">{attribution.displayName}</span>
      )}
      {attribution.kind === 'agent' ? (
        <span
          className="inline-flex min-w-0 items-center gap-1 rounded-sm border border-dashed px-1 py-px font-mono text-[9px] tracking-wide"
          style={{ borderColor: attribution.color, color: attribution.color }}
        >
          <span aria-hidden="true">◇</span>
          <span className="truncate max-w-[110px]">{attribution.agentLabel}</span>
        </span>
      ) : null}
    </span>
  );
}

/**
 * A human and their own agents as one pair: the human first, that sponsor's agents
 * indented beneath in the same colour.
 */
export function SponsorPair({ group }: { group: PresenceGroup }) {
  return (
    <span className="inline-flex flex-col leading-tight" data-sponsor={group.badge}>
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-soft">
        <span
          className="grid size-[18px] place-items-center rounded-full text-[8.5px] font-semibold text-white"
          style={{ backgroundColor: group.color }}
          aria-hidden="true"
        >
          {group.initials}
        </span>
        {group.human === null ? `${group.displayName} (away)` : group.displayName}
      </span>
      {group.agents.map((agent) => (
        <span
          key={agent.agentSessionId ?? agent.key}
          className="ml-[9px] inline-flex items-center gap-1 border-l pl-2 font-mono text-[9px] tracking-wide"
          style={{ borderColor: group.color, color: group.color }}
          data-agent-session={agent.agentSessionId ?? undefined}
        >
          <span aria-hidden="true">◇</span>
          <span className="truncate max-w-[104px]">{agent.agentLabel}</span>
        </span>
      ))}
    </span>
  );
}
