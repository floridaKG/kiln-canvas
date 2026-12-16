import { describe, expect, it } from 'vitest';
import {
  AutoresearchLoop,
  Branch,
  BranchId,
  CheckId,
  CheckRun,
  CherryPickRequest,
  LoopId,
  MergeRequestId,
  ObjectId,
  PrototypeCard,
  Revision,
  RevisionId,
  RunId,
  SharedRevisionPayload,
  SuiteId,
  Trial,
  TrialId,
  Variant,
  VariantId,
  type PrototypeContent,
} from '@kiln/protocol';
import type { RaceSurface } from '../canvas/raceAdapter';
import type { RoomApi } from './roomApi';
import { FIXTURE_NOW, ROOM_ID_VALUE, alexHuman, alexSponsor } from './fixtures';
import { parameterizeWidth, synthesize, wholePrototypePart, VARIANT_PARAMS } from './fork';

function prototype(css: string): PrototypeContent {
  return {
    type: 'prototype',
    title: 'Fork me',
    viewport: 'desktop',
    source: { html: '<main class="card"></main>', css, js: '' },
    checkBar: [
      {
        kind: 'overflow',
        checkId: CheckId.parse('chk_ovf01'),
        label: 'No overflow',
        viewportWidth: 390,
        maxHorizontalOverflowPx: 0,
      },
    ],
  };
}

describe('parameterizeWidth', () => {
  it('turns a fixed card width into the loop placeholder', () => {
    const fork = parameterizeWidth(prototype('.card { width: 560px; padding: 32px; }'));
    expect(fork.source.css).toContain('width: {{cardWidth}}px');
    expect(fork.source.css).toContain('padding: 32px');
  });

  it('leaves an already-parameterized source untouched', () => {
    const source = '.card { width: {{cardWidth}}px; }';
    expect(parameterizeWidth(prototype(source)).source.css).toBe(source);
  });

  it('leaves a card with no width declaration alone', () => {
    const source = '.card { padding: 32px; }';
    expect(parameterizeWidth(prototype(source)).source.css).toBe(source);
  });

  it('does not touch widths outside the card rule', () => {
    const fork = parameterizeWidth(prototype('.hero { width: 900px; } .card { width: 560px; }'));
    expect(fork.source.css).toContain('.hero { width: 900px; }');
    expect(fork.source.css).toContain('.card { width: {{cardWidth}}px; }');
  });

  it('parameterizes a fluid card width too, so variants still differ', () => {
    const fork = parameterizeWidth(prototype('.card { width: 100%; }'));
    expect(fork.source.css).toContain('width: {{cardWidth}}px');
  });

  it('drops the old max-width cap so declared and rendered width agree', () => {
    const fork = parameterizeWidth(prototype('.card { width: 100%; max-width: 560px; }'));
    expect(fork.source.css).toContain('width: {{cardWidth}}px');
    expect(fork.source.css).not.toContain('max-width');
  });

  it('keeps html and js intact', () => {
    const fork = parameterizeWidth(prototype('.card { width: 560px; }'));
    expect(fork.source.html).toBe('<main class="card"></main>');
    expect(fork.source.js).toBe('');
  });
});

describe('VARIANT_PARAMS', () => {
  it('races widths that straddle the 390px overflow viewport', () => {
    const widths = VARIANT_PARAMS.map((candidate) => candidate.params['cardWidth']);
    expect(widths.some((width) => Number(width) <= 390)).toBe(true);
    expect(widths.some((width) => Number(width) > 390)).toBe(true);
  });

  it('gives every variant a distinct label and width', () => {
    const labels = new Set(VARIANT_PARAMS.map((candidate) => candidate.label));
    const widths = new Set(VARIANT_PARAMS.map((candidate) => candidate.params['cardWidth']));
    expect(labels.size).toBe(VARIANT_PARAMS.length);
    expect(widths.size).toBe(VARIANT_PARAMS.length);
  });
});

describe('wholePrototypePart', () => {
  it('names the root element by id when it has one', () => {
    expect(wholePrototypePart('<main id="app"><h1>x</h1></main>')).toEqual({
      selector: '#app',
      granularity: 'section',
      label: 'whole prototype',
    });
  });

  it('falls back to the root tag when there is no id', () => {
    expect(wholePrototypePart('<section class="card">hi</section>')?.selector).toBe('section');
  });

  it('refuses markup with no element to cherry-pick', () => {
    expect(wholePrototypePart('')).toBeNull();
    expect(wholePrototypePart('<!-- only a comment -->')).toBeNull();
  });
});

const FORK_OBJ = ObjectId.parse('obj_fork01');
const TARGET_OBJ = ObjectId.parse('obj_target01');
const FORK_REV = RevisionId.parse('rev_fork01');
const TARGET_REV = RevisionId.parse('rev_target01');
const CANDIDATE_REV = RevisionId.parse('rev_cand01');
const MERGE_ID = MergeRequestId.parse('mrg_flow01');
const BRANCH_ID = BranchId.parse('brn_race01');
const LOOP_ID = LoopId.parse('lop_race01');
const TARGET_LOOP_ID = LoopId.parse('lop_target01');

function prototypeCardFor(id: typeof FORK_OBJ, title: string) {
  return PrototypeCard.parse({
    id,
    roomId: ROOM_ID_VALUE,
    type: 'prototype',
    title,
    source: { html: '<main id="app"></main>', css: '', js: 'console.log(1);' },
    viewport: 'desktop',
    checkBar: [
      { kind: 'console-error', checkId: CheckId.parse('chk_flow01'), label: 'No errors', maxErrors: 0 },
    ],
    x: 0,
    y: 0,
    width: 320,
    height: 240,
    zIndex: 1,
    ownerSponsorId: alexSponsor.id,
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
    lastCheckRunId: null,
  });
}

function prototypeRevisionFor(objectId: typeof FORK_OBJ, revisionId: typeof FORK_REV, seq: number, html: string) {
  return Revision.parse({
    revisionId,
    objectId,
    parentRevisionId: null,
    seq,
    author: alexHuman,
    payload: SharedRevisionPayload.parse({
      type: 'prototype',
      title: 'Forked prototype',
      source: { html, css: '', js: 'console.log(1);' },
      viewport: 'desktop',
      checkBar: [
        { kind: 'console-error', checkId: CheckId.parse('chk_flow01'), label: 'No errors', maxErrors: 0 },
      ],
    }),
    createdAt: FIXTURE_NOW,
  });
}

function synthesisHarness(options: { red?: boolean; targetHasLoop?: boolean } = {}) {
  const forkCard = prototypeCardFor(FORK_OBJ, 'Forked');
  const targetCard = prototypeCardFor(TARGET_OBJ, 'Target');
  const winningRevision = prototypeRevisionFor(
    FORK_OBJ,
    FORK_REV,
    1,
    '<main id="app"><h1>Winner</h1></main>',
  );
  const targetRevision = prototypeRevisionFor(TARGET_OBJ, TARGET_REV, 1, '<main id="app"></main>');
  const trial = Trial.parse({
    id: TrialId.parse('tri_flow01'),
    loopId: LOOP_ID,
    variantId: VariantId.parse('var_flow01'),
    runId: RunId.parse('run_flow01'),
    score: 1,
    scoreDelta: null,
    outcome: { outcome: 'keep', producedRevisionId: FORK_REV },
    measuredAt: FIXTURE_NOW,
  });
  const variant = Variant.parse({
    id: VariantId.parse('var_flow01'),
    loopId: LOOP_ID,
    branchId: BRANCH_ID,
    label: 'clean',
    params: {},
    revisionId: FORK_REV,
    parentVariantId: null,
    direction: { label: 'clean', rationale: null },
    createdAt: FIXTURE_NOW,
  });
  const candidateRevision = prototypeRevisionFor(
    TARGET_OBJ,
    CANDIDATE_REV,
    2,
    '<main id="app"><h1>Winner</h1></main>',
  );
  const merge = CherryPickRequest.parse({
    id: MERGE_ID,
    roomId: ROOM_ID_VALUE,
    sourceBranchId: BRANCH_ID,
    sourceObjectId: FORK_OBJ,
    sourceRevisionId: FORK_REV,
    targetObjectId: TARGET_OBJ,
    targetRevisionId: TARGET_REV,
    parts: [{ selector: '#app', granularity: 'section', label: 'whole prototype' }],
    candidateRevisionId: options.red === true ? null : CANDIDATE_REV,
    conflict: options.red === true ? 'conflicted' : 'none',
    status: options.red === true ? 'ready' : 'synthesized',
    requestedBy: alexHuman,
    acceptedBy: null,
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
  });
  const branch = Branch.parse({
    id: BranchId.parse('brn_merge01'),
    roomId: ROOM_ID_VALUE,
    objectId: TARGET_OBJ,
    name: `merge ${MERGE_ID}`,
    parentRevisionId: TARGET_REV,
    headRevisionId: CANDIDATE_REV,
    createdBy: alexHuman,
    createdAt: FIXTURE_NOW,
  });
  const run = CheckRun.parse({
    id: RunId.parse('run_synth01'),
    suiteId: SuiteId.parse('sut_flow01'),
    roomId: ROOM_ID_VALUE,
    objectId: TARGET_OBJ,
    revisionId: CANDIDATE_REV,
    status: options.red === true ? 'failed' : 'passed',
    results: [
      {
        checkId: 'chk_flow01',
        status: options.red === true ? 'failed' : 'passed',
        exitCode: options.red === true ? 1 : 0,
        durationMs: 1,
      },
    ],
    startedAt: FIXTURE_NOW,
    finishedAt: FIXTURE_NOW,
  });
  const loops = options.targetHasLoop === true
    ? [
        AutoresearchLoop.parse({
          id: TARGET_LOOP_ID,
          roomId: ROOM_ID_VALUE,
          objectId: TARGET_OBJ,
          suiteId: SuiteId.parse('sut_flow01'),
          metricName: 'checks-passing',
          direction: 'maximize',
          iterationBudget: 4,
          iterationsUsed: 0,
          status: 'open',
          bestScore: null,
          bestVariantId: null,
          createdAt: FIXTURE_NOW,
        }),
      ]
    : [];
  const createdLoops: string[] = [];
  const mergeInputs: unknown[] = [];
  const synthesizeInputs: unknown[] = [];
  const api = {
    snapshot: async () => ({ revisions: [winningRevision], cards: [forkCard, targetCard], loops }),
    createLoop: async (objectId: string) => {
      createdLoops.push(objectId);
      return {
        loop: AutoresearchLoop.parse({
          id: TARGET_LOOP_ID,
          roomId: ROOM_ID_VALUE,
          objectId: TARGET_OBJ,
          suiteId: SuiteId.parse('sut_flow01'),
          metricName: 'checks-passing',
          direction: 'maximize',
          iterationBudget: 12,
          iterationsUsed: 0,
          status: 'open',
          bestScore: null,
          bestVariantId: null,
          createdAt: FIXTURE_NOW,
        }),
      };
    },
  } as unknown as RoomApi;
  const surface = {
    createMerge: async (input: unknown) => {
      mergeInputs.push(input);
      return merge;
    },
    synthesize: async (request: unknown) => {
      synthesizeInputs.push(request);
      return {
        merge,
        branch,
        candidateRevisionId: options.red === true ? null : CANDIDATE_REV,
        revision: candidateRevision,
        run,
      };
    },
  } as unknown as RaceSurface;
  return {
    input: {
      api,
      surface,
      forkCard,
      winner: { trial, variant },
      targetCard,
      targetRevision,
    },
    createdLoops,
    mergeInputs,
    synthesizeInputs,
  };
}

describe('synthesize asks the authority to compose and measure the candidate', () => {
  it('gives the target a loop when it has none, then passes that loop to synthesize', async () => {
    const harness = synthesisHarness();
    const outcome = await synthesize(harness.input);

    expect(harness.createdLoops).toEqual([String(TARGET_OBJ)]);
    expect(harness.mergeInputs[0]).toMatchObject({
      sourceObjectId: FORK_OBJ,
      sourceRevisionId: FORK_REV,
      targetObjectId: TARGET_OBJ,
      targetRevisionId: TARGET_REV,
      parts: [{ selector: '#app', granularity: 'section', label: 'whole prototype' }],
    });
    expect(harness.synthesizeInputs[0]).toMatchObject({
      merge: { id: MERGE_ID },
      loopId: String(TARGET_LOOP_ID),
    });
    expect(outcome.mergeId).toBe(MERGE_ID);
    expect(outcome.candidateRevisionId).toBe(CANDIDATE_REV);
    expect(outcome.candidate?.source.html).toContain('Winner');
    expect(outcome.run.status).toBe('passed');
  });

  it('reuses the target loop it already has instead of creating another', async () => {
    const harness = synthesisHarness({ targetHasLoop: true });
    await synthesize(harness.input);

    expect(harness.createdLoops).toEqual([]);
    expect(harness.synthesizeInputs[0]).toMatchObject({ loopId: String(TARGET_LOOP_ID) });
  });

  it('returns no candidate when the authority measured the synthesis red', async () => {
    const harness = synthesisHarness({ red: true });
    const outcome = await synthesize(harness.input);

    expect(outcome.candidateRevisionId).toBeNull();
    expect(outcome.candidate).toBeNull();
    expect(outcome.merge.status).toBe('ready');
    expect(outcome.merge.conflict).toBe('conflicted');
    expect(outcome.run.status).toBe('failed');
  });
});
