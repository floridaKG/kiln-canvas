import type {
  AutoresearchLoop,
  Branch,
  Card,
  CheckRun,
  CherryPickRequest,
  MergePart,
  PrototypeContent,
  Revision,
  RevisionId,
  RoomId,
  Trial,
  Variant,
} from '@kiln/protocol';
import { RoomApi } from '../room/roomApi';

/**
 * The only module that knows how race and synthesize are spelled on the wire.
 * Racing runs one trial per variant through `POST /loops/:id/trials`; synthesizing
 * asks the authority's own generator and check suite to compose and measure the
 * candidate through `POST /merges/:id/synthesize`. Nothing here builds a candidate
 * locally or invents a score.
 */
export interface RaceRequest {
  loopId: string;
  branchId: string;
  revisionId: RevisionId;
  label: string;
  params: Record<string, string | number | boolean>;
}

export interface RaceResult {
  variant: Variant;
  run: CheckRun;
  trial: Trial;
  loop: AutoresearchLoop;
}

export interface SynthesizeRequest {
  /** The merge row created by `createMerge`; the server composes its candidate. */
  merge: CherryPickRequest;
  /** Optional loop whose suite measures the candidate; defaults to the target's latest. */
  loopId?: string;
}

export interface SynthesizeResult {
  merge: CherryPickRequest;
  branch: Branch;
  /** The stored candidate revision, or null when the checks ran red. */
  candidateRevisionId: RevisionId | null;
  /** The attempt revision the server stored, even when its checks ran red. */
  revision: Revision;
  run: CheckRun;
}

export interface RaceSurface {
  readonly backend: 'trials' | 'race';
  forkCard(card: Card, content: PrototypeContent): Promise<{ card: Card; revision: Revision }>;
  createBranch(objectId: string, name: string, fromRevisionId: RevisionId): Promise<Branch>;
  createLoop(objectId: string): Promise<{ loop: AutoresearchLoop }>;
  race(request: RaceRequest): Promise<RaceResult>;
  createMerge(input: {
    sourceBranchId: string | null;
    sourceObjectId: string;
    sourceRevisionId: RevisionId;
    targetObjectId: string;
    targetRevisionId: RevisionId;
    parts: MergePart[];
  }): Promise<CherryPickRequest>;
  synthesize(request: SynthesizeRequest): Promise<SynthesizeResult>;
  /** Promotes the merge's server-composed candidate; the client sends no content. */
  accept(mergeId: string): Promise<CherryPickRequest>;
}

/**
 * Today's backend: one trial per variant through `POST /loops/:id/trials`, and a
 * cherry-pick whose candidate is composed and measured by the authority.
 */
export class TrialRaceSurface implements RaceSurface {
  readonly backend = 'trials' as const;

  constructor(private readonly api: RoomApi) {}

  async forkCard(card: Card, content: PrototypeContent): Promise<{ card: Card; revision: Revision }> {
    const forked = await this.api.createCard({
      content,
      x: card.x,
      y: card.y + card.height + 60,
      width: card.width,
      height: card.height,
      zIndex: card.zIndex,
    });
    const head = await this.api.headRevision(forked.id);
    if (head === null) throw new Error('the fork card was created without a revision');
    const revision = await this.api.landRevision(forked.id, content, head.revisionId);
    return { card: forked, revision };
  }

  createBranch(objectId: string, name: string, fromRevisionId: RevisionId): Promise<Branch> {
    return this.api.createBranch(objectId, name, fromRevisionId);
  }

  async createLoop(objectId: string): Promise<{ loop: AutoresearchLoop }> {
    const { loop } = await this.api.createLoop(objectId);
    return { loop };
  }

  race(request: RaceRequest): Promise<RaceResult> {
    return this.api.recordTrial(
      request.loopId,
      request.branchId,
      request.revisionId,
      request.label,
      request.params,
    );
  }

  createMerge(input: {
    sourceBranchId: string | null;
    sourceObjectId: string;
    sourceRevisionId: RevisionId;
    targetObjectId: string;
    targetRevisionId: RevisionId;
    parts: MergePart[];
  }): Promise<CherryPickRequest> {
    return this.api.createMerge(input);
  }

  synthesize(request: SynthesizeRequest): Promise<SynthesizeResult> {
    return this.api.synthesizeMerge(
      String(request.merge.id),
      request.loopId === undefined ? {} : { loopId: request.loopId },
    );
  }

  accept(mergeId: string): Promise<CherryPickRequest> {
    return this.api.acceptMerge(mergeId);
  }
}

/**
 * The backend that will exist once L08a lands. It is deliberately unimplemented:
 * guessing the request/response shape would produce a client that looks finished
 * and silently disagrees with the server.
 */
export class UnavailableRaceSurface implements RaceSurface {
  readonly backend = 'race' as const;
  private readonly message = 'the server race surface (L08a) has not landed yet';

  private fail(): never {
    throw new Error(this.message);
  }

  async forkCard(): Promise<never> {
    return this.fail();
  }
  async createBranch(): Promise<never> {
    return this.fail();
  }
  async createLoop(): Promise<never> {
    return this.fail();
  }
  async race(): Promise<never> {
    return this.fail();
  }
  async createMerge(): Promise<never> {
    return this.fail();
  }
  async synthesize(): Promise<never> {
    return this.fail();
  }
  async accept(): Promise<never> {
    return this.fail();
  }
}

/** One place to flip the backend when the room lane ships L08a. */
export function createRaceSurface(api: RoomApi, roomId: RoomId): RaceSurface {
  void roomId;
  return new TrialRaceSurface(api);
}
