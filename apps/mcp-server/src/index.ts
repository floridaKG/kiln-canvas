/**
 * Public API of `@kiln/mcp-server`.
 *
 * Importing this module has no side effects: no transport is started, no
 * environment is read, no process handler is installed. The stdio and HTTP entry
 * points are separate bins (`dist/src/bin/*.js`).
 *
 * Decision D3: `apps/server` mounts `createStreamableHttpHandler` and injects a
 * store-backed `RoomClient`; tool logic, validation and token authorization live
 * here and are not re-implemented by the host.
 */

export {
  createKilnServer,
  deriveAgentSessionId,
  SERVER_NAME,
  type KilnServerOptions,
} from "./server.js";

export {
  createStreamableHttpHandler,
  type McpHttpHandler,
  type StreamableHttpHandlerOptions,
} from "./mount.js";

export { createHttpServer } from "./http.js";

export {
  HttpRoomClient,
  type CallContext,
  type HttpRoomClientOptions,
  type RoomClient,
} from "./kiln/client.js";
export { endpoints } from "./kiln/endpoints.js";

export {
  HmacTokenVerifier,
  TokenError,
  extractBearerToken,
  signPayload,
  tokenFromEnv,
  type HmacTokenVerifierOptions,
  type TokenRefusal,
  type TokenVerifier,
  type VerifiedToken,
} from "./auth/token.js";
export { mintDevToken, type MintDevTokenInput } from "./auth/dev-token.js";
export { RemoteTokenVerifier, type RemoteTokenVerifierOptions } from "./auth/remote.js";
export { createTokenVerifier } from "./auth/verifier.js";

export {
  ToolFailure,
  fail,
  fromCapabilityDenial,
  fromHttpFailure,
  fromTokenError,
  toMcpError,
  type FailOptions,
} from "./errors.js";

export { ConfigError, loadConfig, type Config } from "./config.js";

/**
 * The composed tool surface: the protocol's contracts plus the reads this lane
 * owns (`read_room`'s compact index, `read_attention`). A host that dispatches a
 * tool by name parses with these, never with the protocol's `read_room` alone.
 */
export {
  COMMENT_BEARING_TOOLS,
  MCP_TOOL_CONTRACTS,
  MCP_TOOL_NAMES,
  CommentPinInput,
  CommentPinOutput,
  ProposeRippleInput,
  ProposeRippleOutput,
  ReadAttentionEntry,
  ReadAttentionInput,
  ReadAttentionOutput,
  ReadCompareInput,
  ReadCompareOutput,
  RecordReviewVerdictInput,
  RecordReviewVerdictOutput,
  ReplyCommentInput,
  ReplyCommentOutput,
  RequestReviewInput,
  RequestReviewOutput,
  ReviewVerdictValue,
  ReadRoomInput,
  ReadRoomOutput,
  RoomCardIndex,
  TOOL_ACTIONS,
  TOOL_ACTION_RESOLVERS,
  type McpToolName,
  type ReadRoomInput as ReadRoomInputType,
  type ReadRoomOutput as ReadRoomOutputType,
} from "./protocol/contract.js";
