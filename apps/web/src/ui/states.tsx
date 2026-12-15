import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

const ROW_WIDTHS = ['w-11/12', 'w-2/3', 'w-1/3'] as const;

/**
 * Decorative placeholder bars for content that has not arrived. Hidden from
 * assistive tech, so it never stands in for the label a caller must supply.
 */
export function SkeletonRows({ rows = 3, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn('space-y-2', className)} aria-hidden="true" data-skeleton="true">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="space-y-1">
          {ROW_WIDTHS.map((width, bar) => (
            <span
              key={width}
              className={cn(
                'block h-1.5 animate-pulse rounded-full motion-reduce:animate-none',
                bar === ROW_WIDTHS.length - 1 ? 'bg-paper-deep' : 'bg-rule-soft',
                width,
              )}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * A read that is in flight. Use it where the loaded content will appear; the label
 * is announced and also shown, so the wait never depends on the pulse being seen.
 */
export function LoadingState({
  label,
  rows = 3,
  className,
}: { label: string; rows?: number; className?: string }) {
  return (
    <div className={className} role="status" aria-live="polite" data-loading-state="true">
      <span className="sr-only">{label}</span>
      <SkeletonRows rows={rows} />
      <p className="mt-2 font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">{label}</p>
    </div>
  );
}

/**
 * The settled absence of content: not a wait and not a failure. Use it in place of
 * a list or panel that is legitimately empty, with an optional action to start work.
 */
export function EmptyState({
  title,
  body,
  action,
  className,
  tone = 'quiet',
}: {
  title: string;
  body?: string;
  action?: ReactNode;
  className?: string;
  tone?: 'quiet' | 'attention';
}) {
  return (
    <div className={className} data-empty-state="true" data-empty-tone={tone}>
      <p
        className={cn(
          'text-[11.5px] font-semibold',
          tone === 'attention' ? 'text-warn' : 'text-ink',
        )}
      >
        {title}
      </p>
      {body === undefined ? null : (
        <p className="mt-0.5 text-[11px] leading-relaxed text-ink-faint">{body}</p>
      )}
      {action === undefined ? null : (
        <>
          <span className="mt-1 block h-px w-6 bg-rule" aria-hidden="true" />
          <div className="mt-2">{action}</div>
        </>
      )}
    </div>
  );
}
