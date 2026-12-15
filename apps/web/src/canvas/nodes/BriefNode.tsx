import type { ReactNode } from 'react';
import type { ChecklistItem } from '@kiln/protocol';
import type { NodeProps } from '@xyflow/react';
import type { CardNode } from '../projection';
import { CardTypeBadge, StaleBadge, StaleNotice } from '../badges';
import { useRoomActions } from '../context';
import { CardHandles } from './CardHandles';

function Checklist({ title, items }: { title: string; items: readonly ChecklistItem[] }) {
  if (items.length === 0) return null;
  const done = items.filter((item) => item.done).length;
  return (
    <section className="border-t border-rule-soft px-4 py-3 first:border-t-0">
      <header className="mb-1.5 flex items-baseline justify-between">
        <h4 className="font-mono text-[9.5px] uppercase tracking-[0.16em] text-ink-faint">{title}</h4>
        <span className="font-mono text-[9.5px] text-ink-faint">
          {done}/{items.length}
        </span>
      </header>
      <ul className="space-y-1">
        {items.map((item) => (
          <li key={item.id} className="flex items-start gap-2 text-[12px] leading-snug text-ink-soft">
            <span
              className={
                item.done
                  ? 'mt-0.5 grid size-3.5 flex-none place-items-center rounded-[3px] border border-ok bg-ok text-[8px] text-white'
                  : 'mt-0.5 size-3.5 flex-none rounded-[3px] border border-rule bg-white'
              }
              aria-hidden="true"
            >
              {item.done ? '✓' : ''}
            </span>
            <span className={item.done ? 'line-through decoration-rule' : ''}>{item.label}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Minimal markdown: headings, bold, inline code and bullets, rendered as elements. */
function MarkdownBody({ markdown }: { markdown: string }) {
  const blocks = markdown.split(/\n{2,}/);
  return (
    <div className="space-y-2.5">
      {blocks.map((block, blockIndex) => {
        const lines = block.split('\n').filter((line) => line.trim().length > 0);
        const first = lines[0];
        if (first === undefined) return null;
        if (first.startsWith('## ')) {
          return (
            <h3
              key={blockIndex}
              className="font-display text-[15px] font-semibold leading-tight text-ink"
            >
              {first.slice(3)}
            </h3>
          );
        }
        if (lines.every((line) => line.startsWith('- '))) {
          return (
            <ul key={blockIndex} className="space-y-1">
              {lines.map((line) => (
                <li key={line} className="flex gap-2 text-[12.5px] leading-relaxed text-ink-soft">
                  <span className="mt-[7px] size-1 flex-none rounded-full bg-rule" aria-hidden="true" />
                  <span>{inline(line.slice(2))}</span>
                </li>
              ))}
            </ul>
          );
        }
        return (
          <p key={blockIndex} className="text-[12.5px] leading-relaxed text-ink-soft">
            {inline(first)}
          </p>
        );
      })}
    </div>
  );
}

function inline(text: string): ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).filter(Boolean);
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={index} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={index} className="rounded-sm bg-paper-deep px-1 py-px font-mono text-[11px] text-ink">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={index}>{part}</span>;
  });
}

export function BriefNode({ data, selected }: NodeProps<CardNode>) {
  const { card } = data;
  const { rippleForward } = useRoomActions();
  if (card.type !== 'brief') return null;
  return (
    <article className={`card-frame${selected ? ' is-selected' : ''}${data.stale ? ' is-stale' : ''}`}>
      <CardHandles />
      <header className="card-header">
        <CardTypeBadge type="brief" />
        <h2 className="min-w-0 flex-1 truncate font-display text-[16px] font-semibold leading-tight">
          {card.title}
        </h2>
        {data.stale ? <StaleBadge reason={data.staleReason} /> : null}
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
        <div className="px-4 py-3">
          <MarkdownBody markdown={card.bodyMarkdown} />
        </div>
        <Checklist title="Goals" items={card.goals} />
        <Checklist title="Constraints" items={card.constraints} />
        <Checklist title="Open questions" items={card.openQuestions} />
      </div>
      <footer className="card-footer">
        <span className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-ink-faint">
          brief · {card.goals.length} goals
        </span>
        <span className="ml-auto font-mono text-[9.5px] text-ink-faint">
          {card.openQuestions.length} open question{card.openQuestions.length === 1 ? '' : 's'}
        </span>
      </footer>
    </article>
  );
}
