/**
 * The protocol seam.
 *
 * Tool names, input/output schemas, the result envelope and the error envelope
 * all come from `@kiln/protocol`. Nothing here redefines them: this module only
 * adds the mcp-server's own policy (which capability action each tool needs) and
 * re-exports what the rest of the package imports.
 *
 * `@kiln/protocol` exports TypeScript source, so runtime entry points are
 * launched through `tsx` (see package.json scripts).
 */

import type { CapabilityAction, McpToolName } from "@kiln/protocol";

export {
  MCP_TOOL_CONTRACTS,
  MCP_TOOL_NAMES,
  McpError,
  McpErrorCode,
  mcpResult,
  checkCapability,
  HUMAN_ONLY_ACTIONS,
  isHumanOnlyAction,
  Scope,
  ScopedToken,
  AgentActor,
  HumanActor,
  ActorIdentity,
  StaleBaseConflict,
} from "@kiln/protocol";

export type {
  Card,
  CardType,
  McpToolName,
  CapabilityAction,
  PinComment,
  ProjectKit,
  Proposal,
  ProposalDraft,
  ReadObjectOutput,
  ReadOutcomeOutput,
  ReadRoomOutput,
  ReadSelectionOutput,
  ReviewRequest,
  Room,
  SharedRevisionPayload,
  Sponsor,
  StalenessRecord,
} from "@kiln/protocol";

/**
 * Which capability each tool needs. `checkCapability` maps the action to its
 * scope and refuses human-only actions for agents before any scope is read.
 */
export const TOOL_ACTIONS: Readonly<Record<McpToolName, CapabilityAction>> = {
  read_room: "room.read",
  read_object: "object.read",
  read_selection: "object.read",
  place_card_beside: "object.write",
  propose_revision: "revision.propose",
  request_review: "review.request",
  read_outcome: "object.read",
  kiln_pull_accepted: "room.read",
};

/** Tools whose output carries participant-authored prose that must be framed. */
export const COMMENT_BEARING_TOOLS: ReadonlySet<McpToolName> = new Set<McpToolName>(["read_object"]);
