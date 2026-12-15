import {
  AutoresearchLoop as LoopSchema,
  Branch,
  Card as CardSchema,
  CheckRun,
  CheckSuite,
  CherryPickRequest,
  Proposal as ProposalSchema,
  Revision,
  Trial,
  Variant,
  type AutoresearchLoop,
  type Card,
  type MergePart,
  type Proposal,
  type PrototypeContent,
  type RevisionId,
  type RoomId,
  type SharedRevisionPayload,
} from '@kiln/protocol';

/**
 * The L08 surface: fork, race and synthesize. Every call goes to the room
 * authority; nothing here computes a score or a revision locally.
 */
export class RoomApi {
  constructor(
    private readonly origin: string,
    private readonly roomId: RoomId,
    private readonly token: string,
  ) {}

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.origin}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.token}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const parsed: unknown = text.length === 0 ? undefined : JSON.parse(text);
    if (!response.ok) {
      const message =
        typeof parsed === 'object' && parsed !== null && 'message' in parsed
          ? String((parsed as { message: unknown }).message)
          : `HTTP ${response.status}`;
      throw new Error(message);
    }
    return parsed as T;
  }

  /** Latest revision of a card, from the room snapshot's revision list. */
  async headRevision(objectId: string): Promise<Revision | null> {
    const snapshot = await this.call<{ revisions: unknown[] }>('GET', `/rooms/${this.roomId}`);
    const revisions = Revision.array().parse(snapshot.revisions).filter(
      (revision) => revision.objectId === objectId,
    );
    return revisions.reduce<Revision | null>(
      (head, revision) => (head === null || revision.seq > head.seq ? revision : head),
      null,
    );
  }

  /** A fork is a real sibling card, so a cherry-pick has distinct source and target. */
  async createCard(input: {
    content: PrototypeContent;
    x: number;
    y: number;
    width: number;
    height: number;
    zIndex: number;
  }): Promise<Card> {
    return CardSchema.parse(await this.call('POST', `/rooms/${this.roomId}/cards`, input));
  }

  async snapshot(): Promise<{ revisions: Revision[]; cards: Card[] }> {
    const body = await this.call<{ revisions: unknown[]; cards: unknown[] }>('GET', `/rooms/${this.roomId}`);
    return { revisions: Revision.array().parse(body.revisions), cards: CardSchema.array().parse(body.cards) };
  }

  async createBranch(objectId: string, name: string, fromRevisionId: RevisionId): Promise<Branch> {
    return Branch.parse(
      await this.call('POST', `/rooms/${this.roomId}/branches`, { objectId, name, fromRevisionId }),
    );
  }

  async createLoop(objectId: string): Promise<{ loop: AutoresearchLoop; suite: CheckSuite }> {
    const body = await this.call<{ loop: unknown; suite: unknown }>('POST', `/rooms/${this.roomId}/loops`, {
      objectId,
      metricName: 'checks-passing',
      direction: 'maximize',
      iterationBudget: 12,
    });
    return { loop: LoopSchema.parse(body.loop), suite: CheckSuite.parse(body.suite) };
  }

  async recordTrial(
    loopId: string,
    branchId: string,
    revisionId: RevisionId,
    label: string,
    params: Record<string, string | number | boolean>,
  ): Promise<{ variant: Variant; run: CheckRun; trial: Trial; loop: AutoresearchLoop }> {
    const body = await this.call<{ variant: unknown; run: unknown; trial: unknown; loop: unknown }>(
      'POST',
      `/rooms/${this.roomId}/loops/${loopId}/trials`,
      { branchId, revisionId, label, params },
    );
    return {
      variant: Variant.parse(body.variant),
      run: CheckRun.parse(body.run),
      trial: Trial.parse(body.trial),
      loop: LoopSchema.parse(body.loop),
    };
  }

  async createMerge(input: {
    sourceBranchId: string | null;
    sourceObjectId: string;
    sourceRevisionId: RevisionId;
    targetObjectId: string;
    targetRevisionId: RevisionId;
    parts: MergePart[];
  }): Promise<CherryPickRequest> {
    return CherryPickRequest.parse(await this.call('POST', `/rooms/${this.roomId}/merges`, input));
  }

  async acceptMerge(mergeId: string, candidate: SharedRevisionPayload): Promise<CherryPickRequest> {
    return CherryPickRequest.parse(
      await this.call('POST', `/rooms/${this.roomId}/merges/${mergeId}/accept`, { candidate }),
    );
  }

  /**
   * Files a proposal against an explicit base revision. The base is the bound
   * context the human saw, not whatever the head happens to be at send time.
   */
  async createProposal(input: {
    objectId: string;
    baseRevisionId: RevisionId;
    payload: SharedRevisionPayload;
  }): Promise<Proposal> {
    return ProposalSchema.parse(
      await this.call('POST', `/rooms/${this.roomId}/proposals`, {
        draft: input,
        origin: { kind: 'direct' },
      }),
    );
  }

  /** Landing a revision is how a fork's content is stored on its own branch. */
  async landRevision(objectId: string, payload: PrototypeContent, baseRevisionId: RevisionId): Promise<Revision> {
    return Revision.parse(
      await this.call('POST', `/rooms/${this.roomId}/cards/${objectId}/revisions`, {
        payload,
        baseRevisionId,
      }),
    );
  }
}

/** A card's prototype content at a given revision (falls back to the card itself). */
export function prototypeAt(card: Card, revision: Revision | null): PrototypeContent | null {
  if (revision !== null && revision.payload.type === 'prototype') return revision.payload;
  if (card.type === 'prototype') {
    const { id, roomId, x, y, width, height, zIndex, ownerSponsorId, createdAt, updatedAt, lastCheckRunId, ...content } = card;
    void id; void roomId; void x; void y; void width; void height; void zIndex;
    void ownerSponsorId; void createdAt; void updatedAt; void lastCheckRunId;
    return content;
  }
  return null;
}
