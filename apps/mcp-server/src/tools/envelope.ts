/**
 * Result envelope.
 *
 * Success and failure shapes are `mcpResult(...)` from `@kiln/protocol`, so a
 * client can validate what it receives against the same schema the server used.
 * `structuredContent` is only emitted when the payload is untouched protocol
 * output — never for a response whose comment bodies were re-rendered as framed
 * text (see tools/handlers.ts).
 */

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpError, McpToolName } from "../protocol/contract.js";

export interface SuccessEnvelope {
  ok: true;
  output: unknown;
}

export interface FailureEnvelope {
  ok: false;
  error: McpError;
}

export function successResult(
  output: unknown,
  options: { structured: boolean },
): CallToolResult {
  const envelope: SuccessEnvelope = { ok: true, output };
  return {
    content: [{ type: "text", text: JSON.stringify(envelope, null, 2) }],
    ...(options.structured ? { structuredContent: envelope as unknown as Record<string, unknown> } : {}),
  };
}

export function failureResult(error: McpError): CallToolResult {
  const envelope: FailureEnvelope = { ok: false, error };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(envelope, null, 2) }],
    structuredContent: envelope as unknown as Record<string, unknown>,
  };
}

export type { McpToolName };
