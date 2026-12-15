import type { ActorIdentity, CheckResult, LiveCheck } from '@kiln/protocol';
import { cn } from '../lib/cn';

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

export function StaleBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-warn-soft px-2 py-0.5 text-[10.5px] font-semibold text-warn">
      <span className="size-1.5 rounded-full bg-warn" />
      stale
    </span>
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
