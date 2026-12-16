import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Branch,
  BranchId,
  CheckId,
  CheckRun,
  ComposeSectionsResponse,
  ObjectId,
  PrototypeSectionIndex,
  RevisionId,
  RunId,
  SuiteId,
  type Revision,
} from '@kiln/protocol';
import { composeRunView } from '../canvas/mergeStudio';
import {
  FIXTURE_NOW,
  ROOM_ID_VALUE,
  alexHuman,
  fixtureSnapshot,
  mayaHuman,
} from '../room/fixtures';
import {
  MergeStudioModal,
  type MergeBranchOption,
  type MergeStudioModalProps,
  type MergeStudioSelection,
} from './MergeStudioModal';

const FRAME_BRANCH_ID = BranchId.parse('brn_frame01');
const OTHER_BRANCH_ID = BranchId.parse('brn_other01');
const FRAME_OBJ = ObjectId.parse('obj_proto01');
const OTHER_OBJ = ObjectId.parse('obj_brief01');
const REV_FRAME = RevisionId.parse('rev_0003');
const REV_OTHER = RevisionId.parse('rev_0001');

function noop(): void {}

function revisionOf(revisionId: RevisionId): Revision {
  const found = fixtureSnapshot().revisions.find(
    (revision) => revision.revisionId === revisionId,
  );
  if (found === undefined) throw new Error(`no fixture revision ${revisionId}`);
  return found;
}

function frameBranch(): Branch {
  return Branch.parse({
    id: FRAME_BRANCH_ID,
    roomId: ROOM_ID_VALUE,
    objectId: FRAME_OBJ,
    name: 'hero-variant',
    parentRevisionId: RevisionId.parse('rev_0002'),
    headRevisionId: REV_FRAME,
    createdBy: mayaHuman,
    createdAt: FIXTURE_NOW,
  });
}

function otherBranch(): Branch {
  return Branch.parse({
    id: OTHER_BRANCH_ID,
    roomId: ROOM_ID_VALUE,
    objectId: OTHER_OBJ,
    name: 'pricing-copy',
    parentRevisionId: REV_OTHER,
    headRevisionId: REV_OTHER,
    createdBy: alexHuman,
    createdAt: FIXTURE_NOW,
  });
}

function sectionsOf(
  objectId: ObjectId,
  revisionId: RevisionId,
  sections: readonly { key: string; label: string; startLine: number; endLine: number }[],
): PrototypeSectionIndex {
  return PrototypeSectionIndex.parse({ objectId, revisionId, sections: [...sections] });
}

function frameSections(): PrototypeSectionIndex {
  return sectionsOf(FRAME_OBJ, REV_FRAME, [
    { key: 'hero', label: 'Hero', startLine: 1, endLine: 12 },
    { key: 'pricing', label: 'Pricing table', startLine: 14, endLine: 30 },
  ]);
}

function otherSections(): PrototypeSectionIndex {
  return sectionsOf(OTHER_OBJ, REV_OTHER, [
    { key: 'hero', label: 'Brief hero', startLine: 1, endLine: 8 },
    { key: 'faq', label: 'FAQ', startLine: 10, endLine: 24 },
  ]);
}

function branchOptions(overrides: Partial<MergeBranchOption>[] = []): MergeBranchOption[] {
  const base: MergeBranchOption[] = [
    {
      branch: frameBranch(),
      cardTitle: 'Signup hero step',
      revision: revisionOf(REV_FRAME),
      sections: frameSections(),
      sectionsLoading: false,
      sectionsError: null,
    },
    {
      branch: otherBranch(),
      cardTitle: 'Onboarding brief',
      revision: revisionOf(REV_OTHER),
      sections: otherSections(),
      sectionsLoading: false,
      sectionsError: null,
    },
  ];
  return base.map((option, index) => {
    const override = overrides[index];
    return override === undefined ? option : { ...option, ...override };
  });
}

function checkRun(green: boolean): CheckRun {
  return CheckRun.parse({
    id: RunId.parse('run_0103'),
    suiteId: SuiteId.parse('sut_0001'),
    roomId: ROOM_ID_VALUE,
    objectId: FRAME_OBJ,
    revisionId: RevisionId.parse('rev_0103'),
    status: green ? 'passed' : 'failed',
    results: [
      {
        checkId: CheckId.parse('chk_err01'),
        status: 'passed',
        exitCode: 0,
        detail: 'no console errors',
        durationMs: 12,
      },
      {
        checkId: CheckId.parse('chk_ovf01'),
        status: green ? 'passed' : 'failed',
        exitCode: green ? 0 : 1,
        detail: green ? 'no overflow at 390px' : 'overflowed 24px at 390px',
        durationMs: 20,
      },
    ],
    startedAt: FIXTURE_NOW,
    finishedAt: FIXTURE_NOW,
  });
}

function candidate(green: boolean): ComposeSectionsResponse {
  return ComposeSectionsResponse.parse({
    mergeId: 'mrg_0001',
    revisionId: 'rev_0103',
    source: { html: '<main><section id="hero"></section></main>', css: '', js: '' },
    sections: [
      { key: 'hero', fromBranchId: FRAME_BRANCH_ID, revisionId: REV_FRAME },
      { key: 'faq', fromBranchId: OTHER_BRANCH_ID, revisionId: REV_OTHER },
    ],
    run: checkRun(green),
    green,
  });
}

const COMPLETE: MergeStudioSelection = {
  sourceBranchId: FRAME_BRANCH_ID,
  targetBranchId: OTHER_BRANCH_ID,
  sourceKeys: ['hero'],
  targetKeys: ['faq'],
};

function render(overrides: Partial<MergeStudioModalProps> = {}): string {
  const props: MergeStudioModalProps = {
    branches: branchOptions(),
    loading: false,
    error: null,
    busy: false,
    candidate: null,
    run: null,
    onLoadSections: noop,
    onCompose: noop,
    onClose: noop,
    onReload: noop,
    ...overrides,
  };
  return renderToStaticMarkup(createElement(MergeStudioModal, props));
}

function buttonTag(markup: string, needle: string): string {
  const match = markup.match(new RegExp(`<button[^>]*${needle}[^>]*>`));
  if (match === null) throw new Error(`no button carrying ${needle}`);
  return match[0];
}

function buttonElement(markup: string, needle: string): string {
  const match = markup.match(
    new RegExp(`<button[^>]*${needle}[^>]*>[\\s\\S]*?<\\/button>`),
  );
  if (match === null) throw new Error(`no button element carrying ${needle}`);
  return match[0];
}

function isDisabled(element: string): boolean {
  return /\sdisabled=""/.test(element);
}

function buttonLabels(markup: string): string[] {
  return [...markup.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((match) => match[1] ?? '');
}

describe('the merge studio dialog', () => {
  it('renders as a modal dialog with both branch pickers and their kept revisions', () => {
    const markup = render();
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain('Branch A (frame)');
    expect(markup).toContain('Branch B');
    expect(markup).toContain('data-merge-branch="source"');
    expect(markup).toContain('data-merge-branch="target"');
    expect(markup).toContain('Signup hero step · hero-variant · rev 2');
    expect(markup).toContain('Onboarding brief · pricing-copy · rev 1');
  });

  it('shows each section as a toggle with its line range and selection state', () => {
    const markup = render({ initialSelection: COMPLETE });
    const sourceHero = buttonElement(markup, 'data-merge-section="hero" data-side="source"');
    expect(sourceHero).toContain('data-selected="true"');
    expect(sourceHero).toContain('aria-pressed="true"');
    expect(sourceHero).toContain('lines 1–12');

    const targetHero = buttonElement(markup, 'data-merge-section="hero" data-side="target"');
    expect(targetHero).toContain('data-selected="false"');

    const targetFaq = buttonElement(markup, 'data-merge-section="faq" data-side="target"');
    expect(targetFaq).toContain('data-selected="true"');
    expect(targetFaq).toContain('lines 10–24');

    const sourcePricing = buttonElement(markup, 'data-merge-section="pricing" data-side="source"');
    expect(sourcePricing).toContain('data-selected="false"');
  });

  it('enables Compose once both sides have a section', () => {
    const markup = render({ initialSelection: COMPLETE });
    expect(isDisabled(buttonTag(markup, 'data-merge-compose="true"'))).toBe(false);
    expect(markup).toContain('data-merge-ready="true"');
  });

  it('disables Compose and names the blocker while a branch is missing', () => {
    const markup = render({
      initialSelection: { ...COMPLETE, sourceBranchId: null, sourceKeys: [] },
    });
    expect(isDisabled(buttonTag(markup, 'data-merge-compose="true"'))).toBe(true);
    expect(markup).toContain('data-merge-blocker="true"');
    expect(markup).toContain('pick a branch for each side');
  });

  it('disables Compose and names the blocker while a side has no section', () => {
    const markup = render({ initialSelection: { ...COMPLETE, targetKeys: [] } });
    expect(isDisabled(buttonTag(markup, 'data-merge-compose="true"'))).toBe(true);
    expect(markup).toContain('pick a section from each branch');
  });

  it('disables Compose when the same section is chosen from both branches', () => {
    const markup = render({
      initialSelection: { ...COMPLETE, sourceKeys: ['hero'], targetKeys: ['hero'] },
    });
    expect(isDisabled(buttonTag(markup, 'data-merge-compose="true"'))).toBe(true);
    expect(markup).toContain('&quot;hero&quot; is chosen from both branches');
  });

  it('shows a green candidate with its composed sections and measured checks', () => {
    const run = checkRun(true);
    const markup = render({
      initialSelection: COMPLETE,
      candidate: candidate(true),
      run: composeRunView(run),
    });
    expect(markup).toContain('data-merge-candidate="true"');
    expect(markup).toContain('data-merge-candidate-green="true"');
    expect(markup).toContain('candidate rev rev_0103 · checks green');
    expect(markup).toContain('2/2 checks passed · run passed');

    const heroSection = markup.match(/<li[^>]*data-merge-candidate-section="hero"[^>]*>[\s\S]*?<\/li>/);
    expect(heroSection?.[0]).toContain('from hero-variant');
    const faqSection = markup.match(/<li[^>]*data-merge-candidate-section="faq"[^>]*>[\s\S]*?<\/li>/);
    expect(faqSection?.[0]).toContain('from pricing-copy');

    const errorCheck = markup.match(/<li[^>]*data-merge-check="chk_err01"[^>]*>[\s\S]*?<\/li>/);
    expect(errorCheck?.[0]).toContain('data-check-status="passed"');
    expect(errorCheck?.[0]).toContain('no console errors');
    const overflowCheck = markup.match(/<li[^>]*data-merge-check="chk_ovf01"[^>]*>[\s\S]*?<\/li>/);
    expect(overflowCheck?.[0]).toContain('data-check-status="passed"');
    expect(overflowCheck?.[0]).toContain('no overflow at 390px');
  });

  it('shows a red candidate and says the check run could not be read', () => {
    const markup = render({
      initialSelection: COMPLETE,
      candidate: candidate(false),
      run: null,
    });
    expect(markup).toContain('data-merge-candidate-green="false"');
    expect(markup).toContain('candidate rev rev_0103 · checks red — nothing was accepted');
    expect(markup).toContain('data-merge-run="unreadable"');
    expect(markup).toContain('no readable check run');
    expect(markup).not.toContain('data-merge-check=');
  });

  it('offers no accept control anywhere in the dialog', () => {
    const markup = render({
      initialSelection: COMPLETE,
      candidate: candidate(true),
      run: composeRunView(checkRun(true)),
    });
    expect(markup).not.toContain('data-merge-accept');
    expect(markup).not.toMatch(/<button[^>]*>\s*accept/i);
    expect(buttonLabels(markup).some((label) => /accept/i.test(label))).toBe(false);
  });

  it('shows an error banner and a Reload control', () => {
    const markup = render({ error: 'the room refused the compose: section not kept' });
    expect(markup).toContain('data-merge-error="true"');
    expect(markup).toContain('the room refused the compose: section not kept');
    expect(markup).toMatch(/<button[^>]*>\s*Reload\s*<\/button>/);
  });

  it('shows a loading state while the branches are read', () => {
    const markup = render({ loading: true, branches: [] });
    expect(markup).toContain('data-loading-state="true"');
    expect(markup).not.toContain('data-merge-branch="source"');
  });

  it('shows sections loading, a sections error, and an empty sections list', () => {
    const loadingMarkup = render({
      branches: branchOptions([{ sections: null, sectionsLoading: true }]),
      initialSelection: COMPLETE,
    });
    expect(loadingMarkup).toContain('data-loading-state="true"');

    const errorMarkup = render({
      branches: branchOptions([{ sections: null, sectionsError: 'this revision has no TSX' }]),
      initialSelection: COMPLETE,
    });
    expect(errorMarkup).toContain('data-merge-sections-error="true"');
    expect(errorMarkup).toContain('this revision has no TSX');

    const emptyMarkup = render({
      branches: branchOptions([{ sections: sectionsOf(FRAME_OBJ, REV_FRAME, []) }]),
      initialSelection: COMPLETE,
    });
    expect(emptyMarkup).toContain('data-empty-state="true"');
  });
});

describe('the merge studio’s polished states', () => {
  it('shows an honest empty state when there are no prototype branches', () => {
    const markup = render({ branches: [] });
    expect(markup).toContain('data-empty-state="true"');
    expect(markup).toContain('No prototype branches to compose.');
    expect(markup).not.toContain('data-merge-branch="source"');
    expect(isDisabled(buttonTag(markup, 'data-merge-compose="true"'))).toBe(true);
  });

  it('does not claim there are no branches when the branch read failed', () => {
    const markup = render({ branches: [], error: 'could not read the room branches' });
    expect(markup).toContain('role="alert"');
    expect(markup).toContain('The branches could not be read.');
    expect(markup).not.toContain('No prototype branches to compose.');
  });

  it('keeps the select focus ring and labels each section group', () => {
    const markup = render({ initialSelection: COMPLETE });
    const select = /<select[^>]*data-merge-branch="source"[^>]*>/.exec(markup)?.[0] ?? '';
    expect(select).not.toContain('outline-none');
    expect(markup).toContain('aria-label="Branch A (frame) sections"');
    expect(markup).toContain('aria-label="Branch B sections"');
  });

  it('announces the composed candidate status', () => {
    const markup = render({
      initialSelection: COMPLETE,
      candidate: candidate(true),
      run: composeRunView(checkRun(true)),
    });
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-live="polite"');
  });
});
