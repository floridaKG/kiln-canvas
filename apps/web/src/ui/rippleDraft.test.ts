import { describe, expect, it } from 'vitest';
import {
  CommentId,
  EdgeId,
  ObjectId,
  Proposal,
  ProposalId,
  RevisionId,
  RoomId,
  SharedRevisionPayload,
} from '@kiln/protocol';
import { alexHuman } from '../room/fixtures';
import { payloadLines } from './RippleDraftModal';

const NOW = '2026-12-15T09:00:00.000Z';

function proposalWith(payload: unknown, origin: unknown): Proposal {
  return Proposal.parse({
    id: ProposalId.parse('prp_0901'),
    roomId: RoomId.parse('room_kiln01'),
    objectId: ObjectId.parse('obj_brief09'),
    baseRevisionId: RevisionId.parse('rev_0901'),
    payload: SharedRevisionPayload.parse(payload),
    author: alexHuman,
    origin,
    status: 'open',
    createdAt: NOW,
    updatedAt: NOW,
  });
}

describe('ripple draft preview — the human sees the change before it is proposed', () => {
  it('shows the brief body a reverse ripple appended, not only its checklists', () => {
    const proposal = proposalWith(
      {
        type: 'brief',
        title: 'Onboarding brief v2',
        bodyMarkdown:
          'Ship a two-step signup.\n\n### Ripple from prototype "Signup hero"\n\n- pin comment cmt_0901: CTA sits below the fold at 390px',
        goals: [{ id: 'itm_goal1', label: 'Cut signup to two steps', done: false }],
        constraints: [],
        openQuestions: [],
      },
      {
        kind: 'reverse-ripple',
        sourceObjectId: ObjectId.parse('obj_proto09'),
        sourceRevisionId: RevisionId.parse('rev_0902'),
        edgeId: EdgeId.parse('edg_0901'),
        commentId: CommentId.parse('cmt_0901'),
      },
    );
    const lines = payloadLines(proposal);
    // Fails if the draft preview stops showing where the quoted comment landed.
    expect(lines.some((line) => line.includes('CTA sits below the fold'))).toBe(true);
    expect(lines[0]).toBe('title: Onboarding brief v2');
    expect(lines.some((line) => line.startsWith('goal:'))).toBe(true);
  });

  it('lists a tasks draft as its rows, with the status each one has', () => {
    const proposal = proposalWith(
      {
        type: 'tasks',
        title: 'Build plan',
        rows: [
          { id: 'itm_task1', title: 'Build the hero step', owner: null, status: 'todo', acceptanceCriteria: [] },
        ],
      },
      { kind: 'forward-ripple', sourceObjectId: ObjectId.parse('obj_brief09'), sourceRevisionId: RevisionId.parse('rev_0901'), edgeId: EdgeId.parse('edg_0901') },
    );
    expect(payloadLines(proposal)).toEqual(['todo · Build the hero step']);
  });
});
