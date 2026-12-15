/**
 * RoomClient — the seam between the tool registry and the Room authority server.
 *
 * One generic method: `@kiln/protocol` owns every input/output shape, so the
 * client only moves a validated input to the room server and returns its output.
 * The room id in the URL always comes from verified token claims, never from the
 * caller's arguments.
 */

import type { ActorIdentity, McpToolName } from "../protocol/contract.js";
import type { VerifiedToken } from "../auth/token.js";
import { fromHttpFailure } from "../errors.js";
import { endpoints } from "./endpoints.js";

export interface CallContext {
  /** Verified scoped token: the only source of room and sponsor. */
  readonly token: VerifiedToken;
  /** Raw bearer token, forwarded so the room server can re-authorize. */
  readonly raw: string;
  /** Who is acting: always the sponsor's agent. */
  readonly actor: ActorIdentity;
  readonly signal?: AbortSignal;
}

export interface RoomClient {
  callTool(name: McpToolName, input: unknown, ctx: CallContext): Promise<unknown>;
}

export interface HttpRoomClientOptions {
  /** Base URL of the Room authority server, e.g. http://127.0.0.1:8787 */
  baseUrl: string;
  /** Per-request timeout in ms. Defaults to 15000. */
  timeoutMs?: number;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

export class HttpRoomClient implements RoomClient {
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(options: HttpRoomClientOptions) {
    if (!options.baseUrl || options.baseUrl.trim().length === 0) {
      throw new Error("HttpRoomClient requires KILN_SERVER_URL");
    }
    this.#baseUrl = options.baseUrl.trim().replace(/\/+$/, "");
    this.#timeoutMs = options.timeoutMs ?? 15_000;
    this.#fetch = options.fetchImpl ?? globalThis.fetch;
  }

  async callTool(name: McpToolName, input: unknown, ctx: CallContext): Promise<unknown> {
    const path = endpoints.toolCall(ctx.token.roomId, name);
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;

    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}${path}`, {
        method: "POST",
        signal,
        headers: {
          // The sponsor token is the only credential; it is never logged.
          authorization: `Bearer ${ctx.raw}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        // The actor is sent so the room server can attribute the call and enforce
        // the human-only promotion gate. Identity still originates in the token.
        body: JSON.stringify({ input, actor: ctx.actor }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw fromHttpFailure(503, { message: `Room server unreachable: ${message}` }, path);
    }

    const text = await response.text();
    let parsed: unknown;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        throw fromHttpFailure(502, { message: "Room server returned a non-JSON body." }, path);
      }
    }

    if (!response.ok) {
      throw fromHttpFailure(response.status, parsed, path);
    }
    return parsed;
  }
}
