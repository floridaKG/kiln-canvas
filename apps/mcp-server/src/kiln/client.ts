/**
 * RoomClient — the seam between tool handlers and the Room authority server.
 *
 * Tool handlers never speak HTTP directly and never learn a room id from
 * arguments: `CallContext.roomId` comes from verified token claims, and
 * `CallContext.token` is the bearer credential the room server re-checks.
 *
 * `HttpRoomClient` is the only implementation in this package. Tests swap in a
 * mock HTTP server rather than a mock client, so the real request shape is
 * exercised.
 */

import { KilnMcpError, unauthorized, type UnauthorizedReason } from "../errors.js";
import type {
  PlaceCardBesideInput,
  ProposeRevisionInput,
  PullAcceptedInput,
  ReadObjectInput,
  ReadOutcomeInput,
  ReadRoomInput,
  ReadSelectionInput,
  RequestReviewInput,
} from "../protocol/contract.js";
import { endpoints } from "./endpoints.js";
import type {
  CardView,
  ExportKit,
  OutcomeView,
  ProposalView,
  ReviewRequestView,
  RoomView,
  SelectionView,
} from "./types.js";

export interface CallContext {
  /** Sponsor the agent acts for. From the token, never from arguments. */
  readonly sponsorId: string;
  /** Room the token is bound to. From the token, never from arguments. */
  readonly roomId: string;
  /** Raw bearer token, forwarded so the room server can re-authorize. */
  readonly token: string;
  readonly signal?: AbortSignal;
}

export interface RoomClient {
  readRoom(input: ReadRoomInput, ctx: CallContext): Promise<RoomView>;
  readObject(input: ReadObjectInput, ctx: CallContext): Promise<CardView>;
  readSelection(input: ReadSelectionInput, ctx: CallContext): Promise<SelectionView>;
  placeCardBeside(input: PlaceCardBesideInput, ctx: CallContext): Promise<CardView>;
  proposeRevision(input: ProposeRevisionInput, ctx: CallContext): Promise<ProposalView>;
  requestReview(input: RequestReviewInput, ctx: CallContext): Promise<ReviewRequestView>;
  readOutcome(input: ReadOutcomeInput, ctx: CallContext): Promise<OutcomeView>;
  pullAccepted(input: PullAcceptedInput, ctx: CallContext): Promise<ExportKit>;
}

export interface HttpRoomClientOptions {
  /** Base URL of the Room authority server, e.g. http://127.0.0.1:8787 */
  baseUrl: string;
  /** Per-request timeout in ms. Defaults to 15000. */
  timeoutMs?: number;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${path}`;
}

export class HttpRoomClient implements RoomClient {
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(options: HttpRoomClientOptions) {
    if (!options.baseUrl || options.baseUrl.trim().length === 0) {
      throw new Error("HttpRoomClient requires KILN_SERVER_URL");
    }
    this.#baseUrl = options.baseUrl.trim();
    this.#timeoutMs = options.timeoutMs ?? 15_000;
    this.#fetch = options.fetchImpl ?? globalThis.fetch;
  }

  async #request<T>(
    method: "GET" | "POST",
    path: string,
    ctx: CallContext,
    body?: unknown,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;

    let response: Response;
    try {
      response = await this.#fetch(joinUrl(this.#baseUrl, path), {
        method,
        signal,
        headers: {
          // The sponsor token is the only credential; it is never logged.
          authorization: `Bearer ${ctx.token}`,
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new KilnMcpError("upstream_error", `Room server unreachable: ${message}`, { method, path });
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    let parsed: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        throw new KilnMcpError("upstream_error", "Room server returned a non-JSON body.", {
          status: response.status,
          path,
        });
      }
    }

    if (!response.ok) {
      throw mapHttpFailure(response.status, parsed, path);
    }
    return parsed as T;
  }

  async readRoom(input: ReadRoomInput, ctx: CallContext): Promise<RoomView> {
    const query = input.includeCards === false ? "?includeCards=false" : "";
    return this.#request<RoomView>("GET", `${endpoints.room(ctx.roomId)}${query}`, ctx);
  }

  async readObject(input: ReadObjectInput, ctx: CallContext): Promise<CardView> {
    return this.#request<CardView>("GET", endpoints.card(ctx.roomId, input.objectId), ctx);
  }

  async readSelection(_input: ReadSelectionInput, ctx: CallContext): Promise<SelectionView> {
    return this.#request<SelectionView>("GET", endpoints.selection(ctx.roomId), ctx);
  }

  async placeCardBeside(input: PlaceCardBesideInput, ctx: CallContext): Promise<CardView> {
    return this.#request<CardView>(
      "POST",
      endpoints.placeCardBeside(ctx.roomId, input.besideObjectId),
      ctx,
      {
        side: input.side ?? "right",
        kind: input.kind,
        title: input.title,
        content: input.content,
        // Provenance is explicit so the room server can attribute the card to
        // the sponsor's agent rather than to the human directly.
        placedBy: { sponsorId: ctx.sponsorId, actorKind: "agent" as const },
      },
    );
  }

  async proposeRevision(input: ProposeRevisionInput, ctx: CallContext): Promise<ProposalView> {
    return this.#request<ProposalView>("POST", endpoints.proposals(ctx.roomId), ctx, {
      cardId: input.objectId,
      baseRevisionId: input.baseRevisionId,
      content: input.content,
      summary: input.summary,
      proposedBy: { sponsorId: ctx.sponsorId, actorKind: "agent" as const },
      // Agents may propose only. This field is informational for the server's
      // audit trail; the server enforces the human-only acceptance gate.
      requestedAction: "propose",
    });
  }

  async requestReview(input: RequestReviewInput, ctx: CallContext): Promise<ReviewRequestView> {
    return this.#request<ReviewRequestView>("POST", endpoints.reviewRequests(ctx.roomId), ctx, {
      cardId: input.objectId,
      revisionId: input.revisionId,
      note: input.note,
      requestedBy: { sponsorId: ctx.sponsorId, actorKind: "agent" as const },
    });
  }

  async readOutcome(input: ReadOutcomeInput, ctx: CallContext): Promise<OutcomeView> {
    return this.#request<OutcomeView>("GET", endpoints.outcome(ctx.roomId, input.outcomeId), ctx);
  }

  async pullAccepted(input: PullAcceptedInput, ctx: CallContext): Promise<ExportKit> {
    const query =
      input.objectIds && input.objectIds.length > 0
        ? `?objectIds=${encodeURIComponent(input.objectIds.join(","))}`
        : "";
    return this.#request<ExportKit>("GET", `${endpoints.exportKit(ctx.roomId)}${query}`, ctx);
  }
}

function mapHttpFailure(status: number, body: unknown, path: string): KilnMcpError {
  const detail = extractDetail(body);
  if (status === 401 || status === 403) {
    const reason: UnauthorizedReason = "upstream_rejected";
    return unauthorized(reason, detail ?? "Room server rejected the sponsor token.");
  }
  if (status === 409) {
    return new KilnMcpError("stale", detail ?? "The revision this call was based on is no longer current.", {
      status,
      path,
    });
  }
  if (status === 404) {
    return new KilnMcpError("not_found", detail ?? "No such object in this room.", { status, path });
  }
  if (status === 400 || status === 422) {
    return new KilnMcpError("invalid_input", detail ?? "Room server rejected the request body.", {
      status,
      path,
    });
  }
  return new KilnMcpError("upstream_error", detail ?? `Room server failed with status ${status}.`, {
    status,
    path,
  });
}

function extractDetail(body: unknown): string | undefined {
  if (typeof body === "object" && body !== null) {
    const record = body as Record<string, unknown>;
    const error = record["error"];
    if (typeof error === "string") return error;
    if (typeof record["message"] === "string") return record["message"];
    if (typeof error === "object" && error !== null) {
      const nested = (error as Record<string, unknown>)["message"];
      if (typeof nested === "string") return nested;
    }
  }
  return undefined;
}
