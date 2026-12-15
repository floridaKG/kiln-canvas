/**
 * Structured, machine-readable failures for every Kiln MCP tool call.
 *
 * Every tool returns either a success envelope or one of these codes — never a
 * bare exception and never a partial payload.
 *
 * The first three codes mirror the shared error envelope announced for
 * `@kiln/protocol` (unauthorized / out-of-scope / stale). The remaining three
 * are transport/input concerns the protocol envelope does not cover.
 */

export type KilnErrorCode =
  | "unauthorized"
  | "out_of_scope"
  | "stale"
  | "invalid_input"
  | "not_found"
  | "upstream_error";

/** Why an authorization attempt failed. Carried in `details.reason`. */
export type UnauthorizedReason =
  | "missing_token"
  | "malformed_token"
  | "bad_signature"
  | "missing_claim"
  | "expired"
  | "room_mismatch"
  | "upstream_rejected";

export interface KilnErrorEnvelope {
  code: KilnErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

export class KilnMcpError extends Error {
  readonly code: KilnErrorCode;
  readonly details: Record<string, unknown> | undefined;

  constructor(code: KilnErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "KilnMcpError";
    this.code = code;
    this.details = details;
  }

  toEnvelope(): KilnErrorEnvelope {
    return this.details === undefined
      ? { code: this.code, message: this.message }
      : { code: this.code, message: this.message, details: this.details };
  }
}

export function unauthorized(reason: UnauthorizedReason, message: string): KilnMcpError {
  return new KilnMcpError("unauthorized", message, { reason });
}

export function toKilnError(error: unknown): KilnMcpError {
  if (error instanceof KilnMcpError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new KilnMcpError("upstream_error", message);
}
