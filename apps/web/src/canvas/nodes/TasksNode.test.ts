import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReactFlowProvider } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import { ItemId, ObjectId, type TasksCard } from '@kiln/protocol';
import { TasksNode } from './TasksNode';
import type { CardNode } from '../projection';
import { EMPTY_ROOM_STATE } from '@kiln/protocol';
import { ROOM_ID_VALUE, alexHuman } from '../../room/fixtures';

/**
 * The self-serve badge on a task row. The owner marks a row self-serve so claiming
 * it and moving its status need no approval; a row the owner did not mark must not
 * wear the badge, or a human would think a write that still needs approval is
 * free. The component is rendered to real markup, so the selector the UI asserts on
 * is proven present exactly where the flag is true.
 */

function tasksCard(rows: TasksCard['rows']): TasksCard {
  return {
    id: ObjectId.parse('obj_tasks01'),
    roomId: ROOM_ID_VALUE,
    type: 'tasks',
    title: 'Launch checklist',
    rows,
    x: 0,
    y: 0,
    width: 400,
    height: 380,
    zIndex: 1,
    ownerSponsorId: alexHuman.sponsorId,
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
  };
}

function renderNode(card: TasksCard): string {
  const node = {
    id: card.id,
    type: 'tasks',
    position: { x: card.x, y: card.y },
    data: {
      card,
      stale: false,
      staleReason: null,
      rippleBusy: false,
      rippleError: null,
      canRipple: false,
      reverseBusyCommentId: null,
      reverseError: null,
      reverseTargets: [],
      revisionLabels: new Map(),
      comments: [],
      agentLabels: new Map(),
      sponsors: [],
      checkResults: [],
      checkStatus: null,
      roomState: EMPTY_ROOM_STATE,
      compile: null,
    },
  } as unknown as CardNode;
  // The component reads only `data` and `selected`; NodeProps also carries React
  // Flow callbacks this static render never invokes. The handles it renders need a
  // flow provider, as they always have one inside the canvas.
  return renderToStaticMarkup(
    createElement(
      ReactFlowProvider,
      null,
      createElement(TasksNode, { data: node.data, selected: false } as Parameters<typeof TasksNode>[0]),
    ),
  );
}

const row = (id: string, title: string, selfServe?: boolean) => ({
  id: ItemId.parse(id),
  title,
  owner: alexHuman,
  status: 'todo' as const,
  acceptanceCriteria: [],
  ...(selfServe === undefined ? {} : { selfServe }),
});

describe('the self-serve task-row badge', () => {
  it('renders [data-self-serve="true"] on a self-serve row and not on the others', () => {
    const markup = renderNode(
      tasksCard([
        row('itm_free1', 'Claim the staging URL', true),
        row('itm_gated1', 'Approve the pricing copy'),
        row('itm_off1', 'Still needs a human', false),
      ]),
    );
    // Exactly one badge: the one row the owner marked self-serve.
    expect(markup.match(/data-self-serve="true"/g)).toHaveLength(1);
    // And it sits on that row's markup, not on a row that merely has the word in
    // its title: slice the list item that carries the flag and check its title.
    const flagged = markup.slice(0, markup.indexOf('data-self-serve="true"'));
    const lastItem = flagged.lastIndexOf('<li');
    const item = markup.slice(lastItem, markup.indexOf('</li>', lastItem));
    expect(item).toContain('Claim the staging URL');
    expect(item).not.toContain('Approve the pricing copy');
    expect(item).not.toContain('Still needs a human');
  });

  it('shows no badge at all when no row is self-serve', () => {
    const markup = renderNode(tasksCard([row('itm_aaa1', 'One'), row('itm_bbb1', 'Two', false)]));
    expect(markup).not.toContain('data-self-serve');
    expect(markup).not.toContain('self-serve');
  });
});
