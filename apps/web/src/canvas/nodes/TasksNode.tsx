import type { TaskRow } from '@kiln/protocol';
import type { NodeProps } from '@xyflow/react';
import type { CardNode } from '../projection';
import { ActorChip, CardTypeBadge, StaleBadge, StaleNotice } from '../badges';
import { useRoomActions } from '../context';
import { EmptyState } from '../../ui/states';
import { cn } from '../../lib/cn';
import { CardHandles } from './CardHandles';

const STATUS_STYLE: Record<TaskRow['status'], { label: string; pill: string; dot: string }> = {
  todo: { label: 'todo', pill: 'bg-paper-deep text-ink-faint', dot: 'bg-ink-faint' },
  in_progress: { label: 'in progress', pill: 'bg-accent-soft text-accent', dot: 'bg-accent' },
  blocked: { label: 'blocked', pill: 'bg-danger-soft text-danger', dot: 'bg-danger' },
  done: { label: 'done', pill: 'bg-ok-soft text-ok', dot: 'bg-ok' },
};

function OwnerChip({ row }: { row: TaskRow }) {
  if (row.owner === null) {
    return <span className="text-[11px] italic text-ink-faint">unassigned</span>;
  }
  const agent = row.owner.kind === 'agent';
  return (
    <ActorChip
      actor={row.owner}
      displayName={agent ? 'Agent' : 'Human'}
      color={agent ? '#3b5b7a' : '#7a5b3b'}
    />
  );
}

/**
 * Whether a row shows its self-serve badge. The flag is optional on the protocol
 * (rows written before it existed carry no `selfServe` at all), so absence and
 * `false` both mean "needs approval" and only an explicit true is the badge.
 */
export function isSelfServe(row: Pick<TaskRow, 'selfServe'>): boolean {
  return row.selfServe === true;
}

export function TasksNode({ data, selected }: NodeProps<CardNode>) {
  const { card } = data;
  const { rippleForward } = useRoomActions();
  if (card.type !== 'tasks') return null;
  const done = card.rows.filter((row) => row.status === 'done').length;
  return (
    <article className={`card-frame${selected ? ' is-selected' : ''}${data.stale ? ' is-stale' : ''}`}>
      <CardHandles />
      <header className="card-header">
        <CardTypeBadge type="tasks" />
        <h2 className="min-w-0 flex-1 truncate font-display text-[16px] font-semibold leading-tight">
          {card.title}
        </h2>
        {data.stale ? <StaleBadge reason={data.staleReason} /> : null}
        <span className="font-mono text-[10px] text-ink-faint">
          {done}/{card.rows.length}
        </span>
      </header>
      {data.stale ? (
        <StaleNotice
          reason={data.staleReason}
          busy={data.rippleBusy}
          error={data.rippleError}
          canRipple={data.canRipple}
          onRipple={() => rippleForward(card.id)}
        />
      ) : null}
      <div className="card-body">
        {card.rows.length === 0 ? (
          <div className="px-4 py-3">
            <EmptyState
              title="No tasks on this card yet."
              body="An agent's task proposal lands here once a human accepts it."
            />
          </div>
        ) : (
          <ul className="divide-y divide-rule-soft">
            {card.rows.map((row) => {
            const status = STATUS_STYLE[row.status];
            const acceptanceDone = row.acceptanceCriteria.filter((item) => item.done).length;
            return (
              <li key={row.id} className="px-4 py-2.5">
                <div className="flex items-start gap-2">
                  <span
                    className={cn(
                      'mt-[3px] grid size-4 flex-none place-items-center rounded-full border',
                      row.status === 'done'
                        ? 'border-ok bg-ok text-white'
                        : 'border-rule bg-white text-transparent',
                    )}
                    aria-hidden="true"
                  >
                    <span className="text-[8px]">✓</span>
                  </span>
                  <div className="min-w-0 flex-1">
                    <p
                      className={cn(
                        'text-[12.5px] leading-snug',
                        row.status === 'done' ? 'text-ink-faint line-through decoration-rule' : 'text-ink',
                      )}
                    >
                      {row.title}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[9.5px] font-medium',
                          status.pill,
                        )}
                      >
                        <span className={cn('size-1 rounded-full', status.dot)} />
                        {status.label}
                      </span>
                      <OwnerChip row={row} />
                      {isSelfServe(row) ? (
                        <span
                          className="inline-flex items-center rounded-full border border-ok bg-ok-soft px-1.5 py-px font-mono text-[9px] font-semibold uppercase tracking-[0.08em] text-ok"
                          title="The owner marked this row self-serve: claiming it or moving its status needs no approval"
                          data-self-serve="true"
                        >
                          self-serve
                        </span>
                      ) : null}
                      {row.acceptanceCriteria.length > 0 ? (
                        <span className="font-mono text-[9.5px] text-ink-faint">
                          acc {acceptanceDone}/{row.acceptanceCriteria.length}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              </li>
            );
            })}
          </ul>
        )}
      </div>
      <footer className="card-footer">
        <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-ink-faint">
          tasks · {card.rows.length} rows
        </span>
      </footer>
    </article>
  );
}
