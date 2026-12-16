import {
  BranchId,
  CheckRun,
  ComposeSectionsBody,
  MergePart,
  ObjectId,
  RevisionId,
  type CheckResult,
  type ComposeSectionPart,
  type ComposeSectionsResponse,
} from '@kiln/protocol';

/**
 * The check evidence a compose answer carries, reduced to what the studio shows.
 * `run` is typed `unknown` in the protocol, so this is the one place that reads it
 * as a real `CheckRun` and proves the shape before any check is rendered.
 */
export interface ComposeRunView {
  readonly status: CheckRun['status'];
  readonly passed: number;
  readonly total: number;
  readonly checks: readonly {
    readonly checkId: string;
    readonly status: CheckResult['status'];
    readonly detail: string;
  }[];
}

/**
 * Reads the compose answer's `run` field as a `CheckRun`. An absent or unparseable
 * run is not a failed compose: the candidate is still valid, the checks just cannot
 * be shown, so this answers null instead of throwing.
 */
export function composeRunView(run: unknown): ComposeRunView | null {
  const parsed = CheckRun.safeParse(run);
  if (!parsed.success) return null;
  const checks = parsed.data.results.map((result) => ({
    checkId: result.checkId,
    status: result.status,
    detail: result.detail ?? '',
  }));
  return {
    status: parsed.data.status,
    passed: checks.filter((check) => check.status === 'passed').length,
    total: checks.length,
    checks,
  };
}

/** What the human picked in the studio: two branches and the sections from each. */
export interface ComposeSelection {
  readonly sourceBranchId: string | null;
  readonly targetBranchId: string | null;
  readonly sourceKeys: readonly string[];
  readonly targetKeys: readonly string[];
}

/**
 * One side of a compose, as the authority will read it: the branch, the card it
 * belongs to, the kept revision's id and the section keys that revision actually has.
 */
export interface ComposeSideInfo {
  readonly branchId: string;
  readonly objectId: string;
  readonly revisionId: string;
  readonly sectionKeys: readonly string[];
}

/**
 * Why a compose cannot run, or null when it can. Every rule the room enforces is
 * checked here first so the button is disabled with a reason instead of a 400.
 */
export function composeBlocker(input: {
  source: ComposeSideInfo | null;
  target: ComposeSideInfo | null;
  selection: ComposeSelection;
}): string | null {
  const { source, target, selection } = input;
  if (selection.sourceBranchId === null || selection.targetBranchId === null) {
    return 'pick a branch for each side';
  }
  if (source === null || target === null) return 'pick a branch for each side';
  if (source.branchId === target.branchId) return 'source and target are the same branch';
  if (source.objectId === target.objectId) {
    return 'source and target are branches of the same card';
  }
  if (selection.sourceKeys.length === 0 || selection.targetKeys.length === 0) {
    return 'pick a section from each branch';
  }
  for (const key of selection.sourceKeys) {
    if (!source.sectionKeys.includes(key)) {
      return `section "${key}" is not in the frame branch's kept revision`;
    }
  }
  for (const key of selection.targetKeys) {
    if (!target.sectionKeys.includes(key)) {
      return `section "${key}" is not in the other branch's kept revision`;
    }
  }
  const targetKeys = new Set(selection.targetKeys);
  for (const key of selection.sourceKeys) {
    if (targetKeys.has(key)) return `section "${key}" is chosen from both branches`;
  }
  return null;
}

/**
 * The two compose parts, frame side first, with each side's keys in the order the
 * user selected them. Parsed through `ComposeSectionsBody` so a part the room would
 * refuse cannot be built here.
 */
export function composeParts(input: {
  source: ComposeSideInfo;
  target: ComposeSideInfo;
  selection: ComposeSelection;
}): ComposeSectionPart[] {
  const body = ComposeSectionsBody.parse({
    parts: [
      {
        fromBranchId: input.source.branchId,
        revisionId: input.source.revisionId,
        sectionKeys: [...input.selection.sourceKeys],
      },
      {
        fromBranchId: input.target.branchId,
        revisionId: input.target.revisionId,
        sectionKeys: [...input.selection.targetKeys],
      },
    ],
  });
  return body.parts;
}

/**
 * The merge row a compose needs first. `sourceBranchId` names the frame branch and
 * `targetObjectId` the other branch's card, which is the pair the room checks the
 * compose parts against.
 */
export function mergeRequestFor(input: {
  source: ComposeSideInfo;
  target: ComposeSideInfo;
}): {
  sourceBranchId: string;
  sourceObjectId: string;
  sourceRevisionId: RevisionId;
  targetObjectId: string;
  targetRevisionId: RevisionId;
  parts: MergePart[];
} {
  return {
    sourceBranchId: BranchId.parse(input.source.branchId),
    sourceObjectId: ObjectId.parse(input.source.objectId),
    sourceRevisionId: RevisionId.parse(input.source.revisionId),
    targetObjectId: ObjectId.parse(input.target.objectId),
    targetRevisionId: RevisionId.parse(input.target.revisionId),
    parts: [MergePart.parse({ selector: 'main', granularity: 'section', label: 'composed sections' })],
  };
}

/**
 * One line about the composed candidate. It names the revision and the check
 * colour and never claims acceptance: composing measures and stores, nothing more.
 */
export function composeOutcome(response: ComposeSectionsResponse): {
  readonly green: boolean;
  readonly message: string;
} {
  return response.green
    ? { green: true, message: `candidate rev ${response.revisionId} · checks green` }
    : {
        green: false,
        message: `candidate rev ${response.revisionId} · checks red — nothing was accepted`,
      };
}
