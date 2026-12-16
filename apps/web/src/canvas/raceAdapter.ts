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
  SharedRevisionPayload,
  Trial,
  Variant,
} from '@kiln/protocol';
import { RoomApi } from '../room/roomApi';

/**
 * The only module that knows how race and synthesize are spelled on the wire.
 *
 * As of `main` b6b473e the room lane serves `POST /loops`, `POST /loops/:id/trials`,
 * `POST /merges` and `POST /merges/:id/accept`; it does **not** yet serve
 * `POST /loops/:id/race` or `POST /merges/:id/synthesize` (L08a, room lane). Until
 * that SHA lands, racing is composed here from the routes that do exist and
 * synthesizing is a local candidate build the human still has to accept. When the
 * real routes ship, this file changes and nothing else does.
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
  /** The merge row created by `createMerge`; there is no merge read route to re-fetch it. */
  merge: CherryPickRequest;
  candidate: SharedRevisionPayload;
}

export interface SynthesizeResult {
  merge: CherryPickRequest;
  /** The candidate the human is being asked to accept. */
  candidate: SharedRevisionPayload;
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
 * cherry-pick whose candidate is built from the winning revision's rendered source.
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

  async synthesize(request: SynthesizeRequest): Promise<SynthesizeResult> {
    // The server holds no synthesizer yet, so the candidate is the caller's build
    // and is only recorded when a human accepts it. Nothing is composed here that
    // the accept step would then claim came from the server.
    return { merge: request.merge, candidate: request.candidate };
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
