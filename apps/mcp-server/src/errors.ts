/**
 * Error handling.
 *
 * The wire contract for failures is `McpError` from `@kiln/protocol`
 * (`code`, `message`, `retryable`, `requiredScope`, `conflict`). This module
 * carries one through an exception, and maps HTTP and capability denials onto it.
 * No local error codes exist: the protocol enum is the only vocabulary.
 */

import { McpError, StaleBaseConflict, type CapabilityDecision, type McpErrorCode, type Scope } from "@kiln/protocol";
import { TokenError } from "./auth/token.js";

/** Internal carrier so a typed McpError can travel through `throw`. */
export class ToolFailure extends Error {
  readonly error: McpError;

  constructor(error: McpError) {
    super(error.message);
    this.name = "ToolFailure";
    this.error = error;
  }
}

export interface FailOptions {
  retryable?: boolean;
  requiredScope?: Scope | null;
  conflict?: McpError["conflict"];
}

export function fail(code: McpErrorCode, message: string, options: FailOptions = {}): ToolFailure {
  return new ToolFailure(
    McpError.parse({
      code,
      message: message.slice(0, 500),
      retryable: options.retryable ?? false,
      requiredScope: options.requiredScope ?? null,
      conflict: options.conflict ?? null,
    }),
  );
}

/** Capability denials become the protocol's unauthorized / out-of-scope errors. */
export function fromCapabilityDenial(decision: Extract<CapabilityDecision, { allowed: false }>): ToolFailure {
  switch (decision.reason) {
    case "human-only-action":
      return fail("unauthorized", "Promotion is human-only. An agent may propose, never accept or decline.");
    case "foreign-sponsor":
      return fail("unauthorized", "This token belongs to a different sponsor than the acting agent.");
    case "room-mismatch":
      return fail("unauthorized", "This token is bound to a different room than the one requested.");
    case "token-expired":
      return fail("unauthorized", "Token has expired; ask the sponsor for a fresh one.");
    case "not-object-owner":
      return fail("unauthorized", "Only the card's owning sponsor may write it directly; propose a revision instead.");
    case "missing-scope":
      return fail("out-of-scope", `This token does not grant ${decision.requiredScope}.`, {
        requiredScope: decision.requiredScope,
      });
  }
}

export function fromTokenError(error: TokenError): ToolFailure {
  const message =
    error.refusal === "missing"
      ? "No Kiln sponsor token was supplied for this session."
      : error.refusal === "expired"
        ? "Token has expired; ask the sponsor for a fresh one."
        : error.refusal === "bad-signature"
          ? "Token signature did not verify."
          : error.refusal === "inactive"
            ? "This token is not active for any Kiln room; ask the sponsor for a fresh one."
            : error.refusal === "unavailable"
              ? error.message
              : "Token is not a valid Kiln sponsor token.";
  // A verifier outage is retryable; every other refusal is not.
  return fail("unauthorized", message, { retryable: error.refusal === "unavailable" });
}

/** Maps a room-server HTTP failure onto the protocol error envelope. */
export function fromHttpFailure(status: number, body: unknown, path: string): ToolFailure {
  const parsed = parseErrorBody(body);

  if (status === 401 || status === 403) {
    return fail("unauthorized", parsed?.message ?? "Room server rejected the sponsor token.");
  }
  if (status === 409) {
    const conflict = StaleBaseConflict.safeParse(body);
    return fail("stale", parsed?.message ?? "The revision this call was based on is no longer current.", {
      conflict: conflict.success ? conflict.data : null,
    });
  }
  if (status === 404) {
    return fail("not-found", parsed?.message ?? "No such object in this room.");
  }
  if (status === 400 || status === 422) {
    return fail("invalid", parsed?.message ?? "Room server rejected the request.");
  }
  return fail("internal", parsed?.message ?? `Room server failed with status ${status} for ${path}`, {
    retryable: status >= 500,
  });
}

function parseErrorBody(body: unknown): { message?: string } | null {
  if (typeof body !== "object" || body === null) return null;
  const record = body as Record<string, unknown>;
  if (typeof record["message"] === "string") return { message: record["message"] };
  if (typeof record["error"] === "string") return { message: record["error"] };
  return null;
}

/** Anything thrown that is not already an McpError becomes an internal error. */
export function toMcpError(error: unknown): McpError {
  if (error instanceof ToolFailure) return error.error;
  if (error instanceof TokenError) return fromTokenError(error).error;
  const message = error instanceof Error ? error.message : String(error);
  return fail("internal", message).error;
}
