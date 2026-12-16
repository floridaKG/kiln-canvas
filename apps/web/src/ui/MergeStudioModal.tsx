import { useEffect, useRef, useState } from 'react';
import type {
  Branch,
  ComposeSectionsResponse,
  PrototypeSectionIndex,
  Revision,
} from '@kiln/protocol';
import {
  composeBlocker,
  composeOutcome,
  type ComposeRunView,
  type ComposeSideInfo,
} from '../canvas/mergeStudio';
import { cn } from '../lib/cn';
import { useDialogFocus } from '../lib/useDialogFocus';
import { EmptyState, LoadingState } from './states';

export interface MergeBranchOption {
  readonly branch: Branch;
  readonly cardTitle: string;
  /** The kept revision of this branch, from the snapshot; null while unknown. */
  readonly revision: Revision | null;
  readonly sections: PrototypeSectionIndex | null;
  readonly sectionsLoading: boolean;
  readonly sectionsError: string | null;
}

export interface MergeStudioSelection {
  readonly sourceBranchId: string | null;
  readonly targetBranchId: string | null;
  readonly sourceKeys: readonly string[];
  readonly targetKeys: readonly string[];
}

export interface MergeStudioModalProps {
  branches: readonly MergeBranchOption[];
  loading: boolean;
  error: string | null;
  busy: boolean;
  candidate: ComposeSectionsResponse | null;
  /** composeRunView(candidate.run), or null. */
  run: ComposeRunView | null;
  /** Optional pre-selection (used when the modal reopens on the same branches). */
  initialSelection?: MergeStudioSelection;
  /** Asked to fetch sections for a branch's kept revision when it is picked. */
  onLoadSections(branchId: string): void;
  onCompose(input: {
    source: ComposeSideInfo;
    target: ComposeSideInfo;
    selection: MergeStudioSelection;
  }): void;
  onClose(): void;
  onReload(): void;
}

type Side = 'source' | 'target';

const EMPTY_SELECTION: MergeStudioSelection = {
  sourceBranchId: null,
  targetBranchId: null,
  sourceKeys: [],
  targetKeys: [],
};

function optionLabel(option: MergeBranchOption): string {
  const revision =
    option.revision === null ? option.branch.headRevisionId : `rev ${option.revision.seq}`;
  return `${option.cardTitle} · ${option.branch.name} · ${revision}`;
}

function sideInfoOf(option: MergeBranchOption | null): ComposeSideInfo | null {
  if (option === null) return null;
  return {
    branchId: option.branch.id,
    objectId: option.branch.objectId,
    revisionId: option.branch.headRevisionId,
    sectionKeys: option.sections === null ? [] : option.sections.sections.map((section) => section.key),
  };
}

function BranchPicker({
  side,
  label,
  value,
  options,
  onChange,
}: {
  side: Side;
  label: string;
  value: string | null;
  options: readonly MergeBranchOption[];
  onChange(branchId: string): void;
}) {
  return (
    <label className="block">
      <span className="font-mono text-[9px] uppercase tracking-[0.14em] text-ink-faint">{label}</span>
      <select
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value)}
        data-merge-branch={side}
        className="mt-1 w-full rounded-md border border-rule bg-white px-2.5 py-1.5 text-[11.5px] text-ink focus:border-ink"
      >
        <option value="">Pick a branch</option>
        {options.map((option) => (
          <option key={option.branch.id} value={option.branch.id}>
            {optionLabel(option)}
          </option>
        ))}
      </select>
    </label>
  );
}

function SectionPicker({
  side,
  option,
  selectedKeys,
  onToggle,
}: {
  side: Side;
  option: MergeBranchOption | null;
  selectedKeys: readonly string[];
  onToggle(key: string): void;
}) {
  if (option === null) {
    return (
      <p className="text-[11px] leading-relaxed text-ink-faint" data-merge-sections="none">
        Pick a branch to see the sections of its kept revision.
      </p>
    );
  }
  if (option.sectionsLoading) {
    return <LoadingState label="Reading the kept revision's sections" rows={2} />;
  }
  if (option.sectionsError !== null) {
    return (
      <p
        className="rounded-lg bg-danger-soft px-3 py-2 text-[11px] leading-relaxed text-danger"
        role="alert"
        data-merge-sections-error="true"
      >
        {option.sectionsError}
      </p>
    );
  }
  if (option.sections === null) {
    return <LoadingState label="Reading the kept revision's sections" rows={2} />;
  }
  if (option.sections.sections.length === 0) {
    return (
      <EmptyState
        title="This revision has no sections."
        body="A compose can only name the sections the authority found in the kept revision."
      />
    );
  }
  return (
    <ul
      className="space-y-1.5"
      aria-label={`${side === 'source' ? 'Branch A (frame)' : 'Branch B'} sections`}
    >
      {option.sections.sections.map((section) => {
        const selected = selectedKeys.includes(section.key);
        return (
          <li key={section.key}>
            <button
              type="button"
              onClick={() => onToggle(section.key)}
              aria-pressed={selected}
              data-merge-section={section.key}
              data-side={side}
              data-selected={selected ? 'true' : 'false'}
              className={cn(
                'flex w-full items-center gap-2 rounded-lg border px-2.5 py-1.5 text-left transition-colors',
                selected
                  ? 'border-ink bg-ink text-paper'
                  : 'border-rule-soft bg-[#fffdf8] text-ink hover:border-ink-faint',
              )}
            >
              <span className="min-w-0 flex-1 truncate text-[11.5px] font-semibold">{section.label}</span>
              <span className={cn('font-mono text-[9px]', selected ? 'text-paper/70' : 'text-ink-faint')}>
                {`lines ${section.startLine}–${section.endLine}`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Compose two branches' kept revisions into a measured candidate. The room stores
 * the candidate and measures it; nothing here accepts it — a human promotes it
 * through the existing decision path, so this dialog offers no accept control.
 */
export function MergeStudioModal({
  branches,
  loading,
  error,
  busy,
  candidate,
  run,
  initialSelection,
  onLoadSections,
  onCompose,
  onClose,
  onReload,
}: MergeStudioModalProps) {
  const [selection, setSelection] = useState<MergeStudioSelection>(
    initialSelection ?? EMPTY_SELECTION,
  );
  const requested = useRef<Set<string>>(new Set());
  const panelRef = useRef<HTMLDivElement | null>(null);
  useDialogFocus(panelRef, onClose);

  const sourceOption =
    branches.find((option) => option.branch.id === selection.sourceBranchId) ?? null;
  const targetOption =
    branches.find((option) => option.branch.id === selection.targetBranchId) ?? null;

  useEffect(() => {
    for (const option of [sourceOption, targetOption]) {
      if (option === null) continue;
      const branchId: string = option.branch.id;
      if (option.sectionsError !== null) {
        requested.current.delete(branchId);
        continue;
      }
      if (option.sections !== null || option.sectionsLoading) continue;
      if (requested.current.has(branchId)) continue;
      requested.current.add(branchId);
      onLoadSections(branchId);
    }
  }, [sourceOption, targetOption, onLoadSections]);

  const sourceInfo = sideInfoOf(sourceOption);
  const targetInfo = sideInfoOf(targetOption);
  const blocker =
    branches.length === 0
      ? error !== null
        ? 'branches unavailable'
        : 'no prototype branches to compose'
      : composeBlocker({ source: sourceInfo, target: targetInfo, selection });
  const outcome = candidate === null ? null : composeOutcome(candidate);

  const branchName = (branchId: string): string =>
    branches.find((option) => option.branch.id === branchId)?.branch.name ?? branchId;

  const pickBranch = (side: Side, value: string) => {
    const branchId = value === '' ? null : value;
    setSelection((current) =>
      side === 'source'
        ? { ...current, sourceBranchId: branchId, sourceKeys: [] }
        : { ...current, targetBranchId: branchId, targetKeys: [] },
    );
  };

  const toggleKey = (side: Side, key: string) => {
    setSelection((current) => {
      const keys = side === 'source' ? current.sourceKeys : current.targetKeys;
      const next = keys.includes(key) ? keys.filter((entry) => entry !== key) : [...keys, key];
      return side === 'source' ? { ...current, sourceKeys: next } : { ...current, targetKeys: next };
    });
  };

  const compose = () => {
    if (sourceInfo === null || targetInfo === null) return;
    onCompose({ source: sourceInfo, target: targetInfo, selection });
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={panelRef}
        className="modal-panel max-w-[860px]"
        role="dialog"
        aria-modal="true"
        aria-labelledby="merge-studio-title"
        aria-describedby="merge-studio-desc"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex items-start gap-3 border-b border-rule-soft px-6 py-4">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-[9.5px] uppercase tracking-[0.18em] text-accent">
              Merge studio
            </p>
            <h2
              id="merge-studio-title"
              className="mt-1 font-display text-[20px] font-semibold leading-tight"
            >
              Compose a candidate from two branches
            </h2>
            <p id="merge-studio-desc" className="mt-1 text-[11px] text-ink-faint">
              The candidate is measured and stored. Nothing here accepts it: a human accepts it
              through the existing decision path.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="grid size-8 place-items-center rounded-full border border-rule text-ink-faint transition-colors hover:border-ink-faint hover:text-ink"
          >
            ✕
          </button>
        </header>

        <div className="max-h-[58vh] overflow-y-auto px-6 py-4">
          {error === null ? null : (
            <p
              className="mb-3 rounded-lg bg-danger-soft px-3 py-2 text-[11px] leading-relaxed text-danger"
              role="alert"
              data-merge-error="true"
            >
              {error}
            </p>
          )}

          {loading ? (
            <LoadingState label="Reading the room's branches" rows={3} />
          ) : branches.length === 0 ? (
            error !== null ? (
              <EmptyState
                tone="attention"
                title="The branches could not be read."
                body="Use Reload to ask the room again before composing anything."
              />
            ) : (
              <EmptyState
                title="No prototype branches to compose."
                body="Branches appear once a prototype has a kept revision."
              />
            )
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border border-rule-soft bg-[#fffdf8] p-2.5">
                  <BranchPicker
                    side="source"
                    label="Branch A (frame)"
                    value={selection.sourceBranchId}
                    options={branches.filter(
                      (option) => option.branch.id !== selection.targetBranchId,
                    )}
                    onChange={(branchId) => pickBranch('source', branchId)}
                  />
                  <div className="mt-2">
                    <SectionPicker
                      side="source"
                      option={sourceOption}
                      selectedKeys={selection.sourceKeys}
                      onToggle={(key) => toggleKey('source', key)}
                    />
                  </div>
                </div>
                <div className="rounded-lg border border-rule-soft bg-[#fffdf8] p-2.5">
                  <BranchPicker
                    side="target"
                    label="Branch B"
                    value={selection.targetBranchId}
                    options={branches.filter(
                      (option) => option.branch.id !== selection.sourceBranchId,
                    )}
                    onChange={(branchId) => pickBranch('target', branchId)}
                  />
                  <div className="mt-2">
                    <SectionPicker
                      side="target"
                      option={targetOption}
                      selectedKeys={selection.targetKeys}
                      onToggle={(key) => toggleKey('target', key)}
                    />
                  </div>
                </div>
              </div>

              {candidate === null || outcome === null ? null : (
                <section
                  className="mt-4 rounded-lg border border-rule bg-white px-3 py-2.5"
                  data-merge-candidate="true"
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono text-[8.5px] uppercase tracking-[0.1em]',
                        outcome.green ? 'bg-ok-soft text-ok' : 'bg-danger-soft text-danger',
                      )}
                      data-merge-candidate-green={outcome.green ? 'true' : 'false'}
                    >
                      {outcome.green ? 'green' : 'red'}
                    </span>
                    <p
                      className="min-w-0 flex-1 text-[11.5px] font-semibold text-ink"
                      role="status"
                      aria-live="polite"
                      data-merge-outcome="true"
                    >
                      {outcome.message}
                    </p>
                  </div>
                  <p className="mt-1 text-[10.5px] leading-relaxed text-ink-soft">
                    The candidate is measured and stored. Nothing was accepted: a human accepts it
                    through the existing decision path.
                  </p>

                  <ol className="mt-2 space-y-1">
                    {candidate.sections.map((section, index) => (
                      <li
                        key={`${section.key}-${index}`}
                        className="flex items-baseline gap-2 text-[11px]"
                        data-merge-candidate-section={section.key}
                      >
                        <span className="font-mono text-[9.5px] text-ink-faint">{section.key}</span>
                        <span className="text-ink-soft">{`from ${branchName(section.fromBranchId)}`}</span>
                      </li>
                    ))}
                  </ol>

                  {run === null ? (
                    <p className="mt-2 text-[11px] text-ink-faint" data-merge-run="unreadable">
                      The room returned no readable check run for this candidate.
                    </p>
                  ) : (
                    <div className="mt-2">
                      <p
                        className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-ink-faint"
                        data-merge-run-summary="true"
                      >
                        {`${run.passed}/${run.total} checks passed · run ${run.status}`}
                      </p>
                      <ul className="mt-1 space-y-1">
                        {run.checks.map((check, index) => (
                          <li
                            key={`${check.checkId}-${index}`}
                            className="rounded border border-rule-soft bg-[#fffdf8] px-2 py-1 text-[10.5px]"
                            data-merge-check={check.checkId}
                            data-check-status={check.status}
                          >
                            <span className="font-mono text-[9.5px] text-ink-faint">
                              {check.checkId}
                            </span>{' '}
                            <span className="font-semibold text-ink">{check.status}</span>
                            {check.detail === '' ? null : (
                              <span className="text-ink-soft">{` · ${check.detail}`}</span>
                            )}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>

        <footer className="border-t border-rule-soft bg-[#fbf8f1] px-6 py-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              {blocker === null ? (
                <span className="text-[11px] leading-relaxed text-ink-soft" data-merge-ready="true">
                  Composing measures a candidate and stores it; a human accepts it through the
                  existing decision path.
                </span>
              ) : (
                <span className="text-[11px] leading-relaxed text-ink-soft" data-merge-blocker="true">
                  {blocker}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onReload}
                disabled={busy || loading}
                className="rounded-lg border border-rule bg-white px-3 py-1.5 text-[11.5px] font-semibold text-ink-soft hover:border-ink-faint disabled:opacity-40"
              >
                Reload
              </button>
              <button
                type="button"
                onClick={compose}
                disabled={busy || loading || blocker !== null}
                data-merge-compose="true"
                className="rounded-lg bg-ink px-4 py-1.5 text-[11.5px] font-semibold text-paper hover:bg-slate-deep disabled:opacity-40"
              >
                {busy ? 'Composing…' : 'Compose candidate'}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-rule bg-white px-3.5 py-1.5 text-[11.5px] font-semibold text-ink-soft hover:border-ink-faint"
              >
                Done
              </button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  );
}
