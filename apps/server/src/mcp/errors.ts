import { McpError, type McpErrorCode } from '@kiln/protocol';
import { ToolFailure } from '@kiln/mcp-server';
import { ZodError } from 'zod';
import { ApiError, invalidFromZodError, toErrorEnvelope } from '../errors.ts';

const STATUS_BY_CODE: Record<McpErrorCode, number> = {
  unauthorized: 401,
  'out-of-scope': 403,
  stale: 409,
  'not-found': 404,
  invalid: 400,
  internal: 500,
};

export type McpFailure = {
  readonly status: number;
  readonly error: McpError;
};

function codeFor(error: ApiError): McpErrorCode {
  switch (error.code) {
    case 'unauthorized':
      return 'unauthorized';
    case 'forbidden':
      // Authenticated but not allowed: the agent reads this as out-of-scope, and
      // the HTTP status stays 403. `requiredScope` names the scope when one is the
      // reason; an outsider or a wrong-room token simply has none to name.
      return 'out-of-scope';
    case 'out-of-scope':
      return 'out-of-scope';
    case 'not-found':
      return 'not-found';
    case 'stale-base-revision':
    case 'rebase-conflict':
    case 'conflict':
    case 'stale-sequence':
      return 'stale';
    case 'state-limit':
    case 'import-limit':
    case 'import-blocked':
      return 'invalid';
    case 'already-imported':
      return 'stale';
    case 'manifest-invalid':
    case 'manifest-unknown-revision':
    case 'manifest-foreign-room':
    case 'section-unknown':
    case 'section-not-kept':
    case 'section-duplicate':
    case 'compose-incomplete':
      return 'invalid';
    case 'invalid':
      return 'invalid';
    case 'internal':
      return 'internal';
  }
}

/**
 * The MCP surface reports failures with the protocol's `McpError`, not the REST
 * `ErrorEnvelope`, because that is what the tool registry and the agent read. The
 * HTTP status still mirrors the REST semantics so a transport failure and a tool
 * failure are the same event.
 */
export function toMcpFailure(error: unknown): McpFailure {
  // A failure the room tool client already translated (it speaks the mcp lane's
  // vocabulary) keeps its code, so both transports report one failure one way.
  if (error instanceof ToolFailure) {
    return { status: STATUS_BY_CODE[error.error.code], error: error.error };
  }
  if (error instanceof ApiError) {
    const code = codeFor(error);
    return {
      status: STATUS_BY_CODE[code],
      error: McpError.parse({
        code,
        message: error.message,
        retryable: error.retryable,
        requiredScope: error.requiredScope,
        conflict: error.conflict,
      }),
    };
  }
  if (error instanceof ZodError) {
    const invalid = invalidFromZodError(error);
    return {
      status: invalid.status,
      error: McpError.parse({
        code: 'invalid',
        message: invalid.message,
        retryable: false,
        requiredScope: null,
        conflict: null,
      }),
    };
  }
  const mapped = toErrorEnvelope(error);
  const code: McpErrorCode = mapped.status >= 500 ? 'internal' : 'invalid';
  return {
    status: STATUS_BY_CODE[code],
    error: McpError.parse({
      code,
      message: mapped.envelope.message,
      retryable: mapped.status >= 500,
      requiredScope: null,
      conflict: null,
    }),
  };
}
