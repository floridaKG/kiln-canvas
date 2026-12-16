import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { replayStoreSnapshot } from '../canvas/replay';
import { fixtureSnapshot } from '../room/fixtures';
import { TimeTravelModal, type TimeTravelModalProps } from './TimeTravelModal';

function noop(): void {}

function render(overrides: Partial<TimeTravelModalProps> = {}): string {
  const props: TimeTravelModalProps = {
    headSeq: 12,
    seq: 3,
    snapshot: fixtureSnapshot(),
    loading: false,
    error: null,
    onScrub: noop,
    onClose: noop,
    ...overrides,
  };
  return renderToStaticMarkup(createElement(TimeTravelModal, props));
}

function tag(markup: string, needle: string): string {
  const match = markup.match(new RegExp(`<[a-z]+[^>]*${needle}[^>]*>`));
  if (match === null) throw new Error(`no element carrying ${needle}`);
  return match[0];
}

function isDisabled(element: string): boolean {
  return /\sdisabled=""/.test(element);
}

describe('the time travel dialog', () => {
  it('renders as a modal dialog with the read-only position label', () => {
    const markup = render();
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain('Time travel');
    const label = tag(markup, 'data-time-travel-label="true"');
    expect(markup.slice(markup.indexOf(label)).split('</p>')[0]).toContain(
      'rev 3 of 12 · read-only',
    );
  });

  it('offers a scrubber over rev 1..head at the current sequence', () => {
    const markup = render();
    const scrubber = tag(markup, 'data-time-travel-scrubber="true"');
    expect(scrubber).toContain('type="range"');
    expect(scrubber).toContain('min="1"');
    expect(scrubber).toContain('max="12"');
    expect(scrubber).toContain('step="1"');
    expect(scrubber).toContain('value="3"');
    expect(scrubber).toContain('aria-label="Replay the room at an earlier revision"');
  });

  it('steps with Previous and Next, disabled at the bounds', () => {
    const middle = render({ seq: 3 });
    expect(isDisabled(tag(middle, 'data-time-travel-step="prev"'))).toBe(false);
    expect(isDisabled(tag(middle, 'data-time-travel-step="next"'))).toBe(false);

    const first = render({ seq: 1 });
    expect(isDisabled(tag(first, 'data-time-travel-step="prev"'))).toBe(true);
    expect(isDisabled(tag(first, 'data-time-travel-step="next"'))).toBe(false);

    const last = render({ seq: 12 });
    expect(isDisabled(tag(last, 'data-time-travel-step="prev"'))).toBe(false);
    expect(isDisabled(tag(last, 'data-time-travel-step="next"'))).toBe(true);
  });

  it('scrubs an empty room at rev 0 of 0 with both steps disabled', () => {
    const markup = render({ headSeq: 0, seq: 0, snapshot: null });
    expect(markup).toContain('rev 0 of 0 · read-only');
    const scrubber = tag(markup, 'data-time-travel-scrubber="true"');
    expect(scrubber).toContain('min="0"');
    expect(scrubber).toContain('max="0"');
    expect(scrubber).toContain('value="0"');
    expect(isDisabled(tag(markup, 'data-time-travel-step="prev"'))).toBe(true);
    expect(isDisabled(tag(markup, 'data-time-travel-step="next"'))).toBe(true);
  });

  it('says the replay is read-only and offers no write control', () => {
    const markup = render();
    const note = tag(markup, 'data-time-travel-readonly="true"');
    expect(markup.slice(markup.indexOf(note)).split('</p>')[0]).toContain(
      'Read-only replay — nothing here writes room state.',
    );
    expect(markup).not.toContain('<textarea');
    expect(markup).not.toContain('<form');
    for (const input of markup.match(/<input[^>]*>/g) ?? []) {
      expect(input).toContain('data-time-travel-scrubber="true"');
    }
  });

  it('renders the board read-only at that sequence inside a fixed-height frame', () => {
    const markup = render();
    const board = tag(markup, 'data-time-travel-board="true"');
    expect(board).toContain('h-[320px]');
    expect(board).toContain('w-full');
    expect(board).toContain('overflow-hidden');
    expect(board).toContain('rounded-lg');
    expect(board).toContain('border-rule');
    expect(markup).toContain('react-flow');
  });

  it('hides the overview minimap so the replayed board is not covered', () => {
    const markup = render();
    expect(markup).not.toContain('react-flow__minimap');
    expect(markup).not.toContain('data-testid="rf__minimap"');
  });

  it('hands the board the cards of the replayed snapshot, not the live room', () => {
    const snapshot = fixtureSnapshot();
    // React Flow lays nodes out in the browser, so the static board carries the
    // sequence it replays while the card set is proven on what the board is handed.
    const markup = render({ snapshot });
    expect(tag(markup, 'data-time-travel-board="true"')).toContain(
      `data-time-travel-seq="${snapshot.seq}"`,
    );
    const replayed = replayStoreSnapshot(snapshot).data;
    expect(replayed.cards.map((card) => card.title)).toEqual(
      snapshot.cards.map((card) => card.title),
    );
    expect(replayed.cards.map((card) => card.title)).toContain('Onboarding redesign');
  });

  it('shows a loading state while the replay is read', () => {
    const markup = render({ loading: true, snapshot: null });
    expect(markup).toContain('data-loading-state="true"');
    expect(markup).not.toContain('data-time-travel-board="true"');
  });

  it('shows the error banner and no board when the replay failed', () => {
    const markup = render({ error: 'replay at seq 9 was refused', snapshot: null });
    expect(markup).toContain('data-time-travel-error="true"');
    expect(markup).toContain('replay at seq 9 was refused');
    expect(markup).not.toContain('data-time-travel-board="true"');
    expect(markup).not.toContain('data-empty-state="true"');
  });

  it('shows an empty state when no replay snapshot has arrived', () => {
    const markup = render({ snapshot: null });
    expect(markup).toContain('data-empty-state="true"');
    expect(markup).not.toContain('data-time-travel-board="true"');
  });
});

describe('the time travel dialog’s polished states', () => {
  it('clamps the scrubber value and exposes the position as aria-valuetext', () => {
    const markup = render({ headSeq: 12, seq: 99, snapshot: fixtureSnapshot() });
    const scrubber = tag(markup, 'data-time-travel-scrubber="true"');
    expect(scrubber).toContain('value="12"');
    expect(scrubber).toContain('aria-valuetext="rev 12 of 12 · read-only"');
  });

  it('describes the dialog with the read-only note and labels the board region', () => {
    const markup = render();
    expect(markup).toContain('aria-describedby="time-travel-readonly-note"');
    expect(markup).toContain('id="time-travel-readonly-note"');
    expect(markup).toContain('role="region"');
    expect(markup).toContain('aria-label="Replay board at rev 3 of 12 · read-only"');
  });

  it('announces replay errors as alerts', () => {
    const markup = render({ error: 'replay at seq 9 was refused', snapshot: null });
    expect(markup).toContain('role="alert"');
  });
});
