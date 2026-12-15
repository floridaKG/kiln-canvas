/**
 * One uniform result envelope for every tool call.
 *
 * Success: { ok: true,  tool, roomId, sponsorId, data }
 * Failure: { ok: false, tool, error: { code, message, details? } }
 *
 * Both are emitted as MCP `CallToolResult`s: a JSON text block for humans and
 * models, plus `structuredContent` for programmatic clients. Failures set
 * `isError: true` so a client cannot mistake them for data.
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { KilnErrorEnvelope } from "../errors.js";
import type { TokenClaims } from "../auth/claims.js";
import type { ToolName } from "../protocol/contract.js";

export interface ToolSuccessEnvelope<T> {
  ok: true;
  tool: ToolName;
  roomId: string;
  sponsorId: string;
  data: T;
}

export interface ToolErrorEnvelope {
  ok: false;
  tool: string;
  error: KilnErrorEnvelope;
}

export type ToolEnvelope<T> = ToolSuccessEnvelope<T> | ToolErrorEnvelope;

export function successResult<T>(
  tool: ToolName,
  claims: TokenClaims,
  data: T,
): CallToolResult {
  const envelope: ToolSuccessEnvelope<T> = {
    ok: true,
    tool,
    // Echoing the token's binding makes every response auditable: a caller can
    // see exactly which room and sponsor the answer was scoped to.
    roomId: claims.roomId,
    sponsorId: claims.sponsorId,
    data,
  };
  return {
    content: [{ type: "text", text: JSON.stringify(envelope, null, 2) }],
    structuredContent: envelope as unknown as Record<string, unknown>,
  };
}

export function errorResult(tool: string, error: KilnErrorEnvelope): CallToolResult {
  const envelope: ToolErrorEnvelope = { ok: false, tool, error };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(envelope, null, 2) }],
    structuredContent: envelope as unknown as Record<string, unknown>,
  };
}
