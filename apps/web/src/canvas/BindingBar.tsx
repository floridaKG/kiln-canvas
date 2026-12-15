import type { SelectionBinding } from './binding';
import { bindingSentence, bindingStatus, type BindingStatus } from './binding';
import type { Revision } from '@kiln/protocol';
import { cn } from '../lib/cn';

const TYPE_LABEL: Record<SelectionBinding['cardType'], string> = {
  brief: 'Brief',
  prototype: 'Prototype',
  tasks: 'Tasks',
};

/**
 * Shows exactly what the next proposal, comment, review or trial will be bound to
 * before anything is sent. A stale binding is called out and must be re-bound
 * rather than silently reused against a revision the human never saw.
 */
export function BindingBar({
  binding,
  revisions,
  action,
  onRebind,
  onClear,
  disabled = false,
}: {
  binding: SelectionBinding | null;
  revisions: readonly Revision[];
  /** The verb, e.g. `Proposing`; the bar adds `against <type> · rev n`. */
  action: string;
  onRebind(): void;
  onClear(): void;
  disabled?: boolean;
}) {
  const status: BindingStatus = bindingStatus(binding, revisions);
  const stale = status.state === 'stale';
  const none = status.state === 'none';

  return (
    <div
      className={cn(
        'rounded-lg border px-2.5 py-2 text-[11px]',
        stale ? 'border-warn bg-warn-soft' : none ? 'border-rule bg-paper-deep' : 'border-rule bg-white',
      )}
      data-binding={status.state}
    >
      <div className="flex items-center gap-1.5">
        <span className="font-mono text-[8.5px] uppercase tracking-[0.14em] text-ink-faint">Bound context</span>
        <span
          className={cn(
            'rounded px-1 py-px font-mono text-[8.5px] uppercase tracking-[0.1em]',
            stale ? 'bg-warn text-white' : none ? 'bg-ink-faint/20 text-ink-faint' : 'bg-ok-soft text-ok',
          )}
        >
          {stale ? 'stale' : none ? 'none' : 'ready'}
        </span>
      </div>

      <p className="mt-1 leading-relaxed text-ink-soft" data-binding-sentence>
        {bindingSentence(action, status)}
      </p>

      {none ? null : (
        <p className="mt-0.5 truncate font-mono text-[9.5px] text-ink-faint" title={status.binding.title}>
          {TYPE_LABEL[status.binding.cardType]} · {status.binding.title}
        </p>
      )}

      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onRebind}
          disabled={disabled || none}
          className="rounded border border-rule bg-white px-1.5 py-0.5 text-[10px] font-semibold text-ink-soft hover:border-ink-faint disabled:opacity-40"
        >
          {stale ? 'Rebind to current head' : 'Rebind'}
        </button>
        <button
          type="button"
          onClick={onClear}
          disabled={disabled || none}
          className="rounded px-1.5 py-0.5 text-[10px] text-ink-faint hover:text-ink disabled:opacity-40"
        >
          Clear
        </button>
        {stale ? (
          <span className="font-mono text-[9px] text-warn">selection moved on — re-confirm before sending</span>
        ) : null}
      </div>
    </div>
  );
}
