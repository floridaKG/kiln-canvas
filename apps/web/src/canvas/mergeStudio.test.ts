import { describe, expect, it } from 'vitest';
import {
  CheckId,
  CheckRun,
  ComposeSectionsBody,
  ComposeSectionsResponse,
  MergePart,
  ObjectId,
  RevisionId,
  RunId,
  SuiteId,
} from '@kiln/protocol';
import { FIXTURE_NOW, ROOM_ID_VALUE } from '../room/fixtures';
import {
  composeBlocker,
  composeOutcome,
  composeParts,
  composeRunView,
  mergeRequestFor,
  type ComposeSelection,
  type ComposeSideInfo,
} from './mergeStudio';

/** The frame branch: a prototype's kept revision with its own sections. */
const FRAME: ComposeSideInfo = {
  branchId: 'brn_frame01',
  objectId: 'obj_proto01',
  revisionId: 'rev_0003',
  sectionKeys: ['hero', 'pricing'],
};

/** The other branch: a distinct card with its own kept revision. */
const OTHER: ComposeSideInfo = {
  branchId: 'brn_other01',
  objectId: 'obj_brief01',
  revisionId: 'rev_0001',
  sectionKeys: ['hero', 'faq'],
};

const COMPLETE: ComposeSelection = {
  sourceBranchId: FRAME.branchId,
  targetBranchId: OTHER.branchId,
  sourceKeys: ['hero'],
  targetKeys: ['faq'],
};

function checkRun(status: CheckRun['status'], results: CheckRun['results']): CheckRun {
  return CheckRun.parse({
    id: RunId.parse('run_0103'),
    suiteId: SuiteId.parse('sut_0001'),
    roomId: ROOM_ID_VALUE,
    objectId: ObjectId.parse('obj_proto01'),
    revisionId: RevisionId.parse('rev_0103'),
    status,
    results,
    startedAt: FIXTURE_NOW,
    finishedAt: FIXTURE_NOW,
  });
}

function composeResponse(green: boolean): ComposeSectionsResponse {
  return ComposeSectionsResponse.parse({
    mergeId: 'mrg_0001',
    revisionId: 'rev_0103',
    source: { html: '<main><section id="hero"></section></main>', css: '', js: '' },
    sections: [
      { key: 'hero', fromBranchId: FRAME.branchId, revisionId: FRAME.revisionId },
      { key: 'faq', fromBranchId: OTHER.branchId, revisionId: OTHER.revisionId },
    ],
    run: checkRun(green ? 'passed' : 'failed', []),
    green,
  });
}

describe('composeRunView — reads the compose answer check run', () => {
  it('parses a real CheckRun into status, passed/total and per-check rows', () => {
    const run = checkRun('failed', [
      {
        checkId: CheckId.parse('chk_err01'),
        status: 'passed',
        exitCode: 0,
        detail: 'no console errors',
        durationMs: 12,
      },
      {
        checkId: CheckId.parse('chk_ovf01'),
        status: 'failed',
        exitCode: 1,
        detail: 'overflowed 24px at 390px',
        durationMs: 30,
      },
      { checkId: CheckId.parse('chk_con01'), status: 'skipped', exitCode: null, durationMs: 0 },
    ]);
    const view = composeRunView(run);
    expect(view).not.toBeNull();
    expect(view?.status).toBe('failed');
    expect(view?.passed).toBe(1);
    expect(view?.total).toBe(3);
    expect(view?.checks.map((check) => [check.checkId, check.status, check.detail])).toEqual([
      ['chk_err01', 'passed', 'no console errors'],
      ['chk_ovf01', 'failed', 'overflowed 24px at 390px'],
      ['chk_con01', 'skipped', ''],
    ]);
  });

  it('returns null for an absent or unparseable run instead of throwing', () => {
    expect(composeRunView(undefined)).toBeNull();
    expect(composeRunView(null)).toBeNull();
    expect(composeRunView('not a check run')).toBeNull();
    expect(composeRunView({ status: 'passed', results: [] })).toBeNull();
  });
});

describe('composeBlocker — why a compose cannot run', () => {
  it('lets a complete selection from two distinct branches through', () => {
    expect(composeBlocker({ source: FRAME, target: OTHER, selection: COMPLETE })).toBeNull();
  });

  it('refuses a missing branch on either side', () => {
    expect(composeBlocker({ source: null, target: OTHER, selection: COMPLETE })).toBe(
      'pick a branch for each side',
    );
    expect(composeBlocker({ source: FRAME, target: null, selection: COMPLETE })).toBe(
      'pick a branch for each side',
    );
    expect(
      composeBlocker({
        source: FRAME,
        target: OTHER,
        selection: { ...COMPLETE, sourceBranchId: null },
      }),
    ).toBe('pick a branch for each side');
    expect(
      composeBlocker({
        source: FRAME,
        target: OTHER,
        selection: { ...COMPLETE, targetBranchId: null },
      }),
    ).toBe('pick a branch for each side');
  });

  it('refuses the same branch or two branches of the same card', () => {
    const sameBranch: ComposeSideInfo = { ...OTHER, branchId: FRAME.branchId };
    expect(
      composeBlocker({
        source: FRAME,
        target: sameBranch,
        selection: { ...COMPLETE, targetBranchId: FRAME.branchId },
      }),
    ).toBe('source and target are the same branch');

    const sameCard: ComposeSideInfo = { ...OTHER, objectId: FRAME.objectId };
    expect(composeBlocker({ source: FRAME, target: sameCard, selection: COMPLETE })).toBe(
      'source and target are branches of the same card',
    );
  });

  it('refuses when either side has no section selected', () => {
    expect(
      composeBlocker({ source: FRAME, target: OTHER, selection: { ...COMPLETE, sourceKeys: [] } }),
    ).toBe('pick a section from each branch');
    expect(
      composeBlocker({ source: FRAME, target: OTHER, selection: { ...COMPLETE, targetKeys: [] } }),
    ).toBe('pick a section from each branch');
  });

  it('refuses a key the side kept revision does not have', () => {
    expect(
      composeBlocker({
        source: FRAME,
        target: OTHER,
        selection: { ...COMPLETE, sourceKeys: ['missing'] },
      }),
    ).toBe('section "missing" is not in the frame branch\'s kept revision');
    expect(
      composeBlocker({
        source: FRAME,
        target: OTHER,
        selection: { ...COMPLETE, targetKeys: ['pricing'] },
      }),
    ).toBe('section "pricing" is not in the other branch\'s kept revision');
  });

  it('refuses the same section chosen from both branches', () => {
    expect(
      composeBlocker({
        source: FRAME,
        target: OTHER,
        selection: { ...COMPLETE, sourceKeys: ['hero'], targetKeys: ['hero'] },
      }),
    ).toBe('section "hero" is chosen from both branches');
  });
});

describe('composeParts — the two parts the room composes', () => {
  it('names the frame branch first, then the other, with keys in selection order', () => {
    const parts = composeParts({
      source: FRAME,
      target: OTHER,
      selection: { ...COMPLETE, sourceKeys: ['pricing', 'hero'], targetKeys: ['faq'] },
    });
    expect(parts.map((part) => part.fromBranchId)).toEqual([FRAME.branchId, OTHER.branchId]);
    expect(parts[0]?.revisionId).toBe(FRAME.revisionId);
    expect(parts[1]?.revisionId).toBe(OTHER.revisionId);
    expect(parts[0]?.sectionKeys).toEqual(['pricing', 'hero']);
    expect(parts[1]?.sectionKeys).toEqual(['faq']);
  });

  it('produces a body the protocol accepts', () => {
    const parts = composeParts({ source: FRAME, target: OTHER, selection: COMPLETE });
    const body = ComposeSectionsBody.parse({ parts });
    expect(body.parts).toHaveLength(2);
  });
});

describe('mergeRequestFor — the merge row a compose needs first', () => {
  it('names distinct source and target cards with each branch kept revision', () => {
    const request = mergeRequestFor({ source: FRAME, target: OTHER });
    expect(request.sourceBranchId).toBe(FRAME.branchId);
    expect(request.sourceObjectId).toBe(FRAME.objectId);
    expect(request.sourceRevisionId).toBe(FRAME.revisionId);
    expect(request.targetObjectId).toBe(OTHER.objectId);
    expect(request.targetRevisionId).toBe(OTHER.revisionId);
    expect(request.sourceObjectId).not.toBe(request.targetObjectId);
    expect(request.sourceBranchId).not.toBe(OTHER.branchId);
  });

  it('carries one valid section-granularity merge part', () => {
    const request = mergeRequestFor({ source: FRAME, target: OTHER });
    expect(request.parts).toHaveLength(1);
    const part = request.parts[0];
    expect(part?.selector).toBe('main');
    expect(part?.granularity).toBe('section');
    expect(part?.label).toBe('composed sections');
    expect(() => MergePart.parse(part)).not.toThrow();
  });
});

describe('composeOutcome — what the compose answer says happened', () => {
  it('names the revision and a green check result without claiming acceptance', () => {
    const outcome = composeOutcome(composeResponse(true));
    expect(outcome.green).toBe(true);
    expect(outcome.message).toBe('candidate rev rev_0103 · checks green');
    expect(outcome.message).not.toMatch(/accept/i);
  });

  it('says nothing was accepted when the checks are red', () => {
    const outcome = composeOutcome(composeResponse(false));
    expect(outcome.green).toBe(false);
    expect(outcome.message).toBe('candidate rev rev_0103 · checks red — nothing was accepted');
  });
});
