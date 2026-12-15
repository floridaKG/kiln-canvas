/**
 * HTTP endpoints of the Room authority server (`apps/server`, L04).
 *
 * SINGLE ADAPTATION POINT. When the server publishes its routes, only this file
 * changes. The room id always comes from verified token claims.
 */

export const endpoints = {
  /** One route for every tool: the protocol owns the payload shapes. */
  toolCall: (roomId: string, toolName: string) =>
    `/api/rooms/${encodeURIComponent(roomId)}/mcp/tools/${encodeURIComponent(toolName)}`,
  /** Bearer-token verification endpoint, if the server prefers to verify remotely. */
  tokenIntrospection: () => "/api/tokens/introspect",
} as const;
