/**
 * HTTP endpoints of the Room authority server (`apps/server`, L04).
 *
 * SINGLE ADAPTATION POINT. When the server publishes its routes, only this file
 * changes. Paths are relative to `KILN_SERVER_URL`.
 *
 * The room id is always taken from verified token claims, never from tool
 * arguments, so a token for room A can only ever address room A's resources.
 */

export const endpoints = {
  room: (roomId: string) => `/api/rooms/${encodeURIComponent(roomId)}`,
  card: (roomId: string, objectId: string) =>
    `/api/rooms/${encodeURIComponent(roomId)}/cards/${encodeURIComponent(objectId)}`,
  selection: (roomId: string) => `/api/rooms/${encodeURIComponent(roomId)}/selection`,
  placeCardBeside: (roomId: string, besideObjectId: string) =>
    `/api/rooms/${encodeURIComponent(roomId)}/cards/${encodeURIComponent(besideObjectId)}/place-beside`,
  proposals: (roomId: string) => `/api/rooms/${encodeURIComponent(roomId)}/proposals`,
  reviewRequests: (roomId: string) => `/api/rooms/${encodeURIComponent(roomId)}/review-requests`,
  outcome: (roomId: string, outcomeId: string) =>
    `/api/rooms/${encodeURIComponent(roomId)}/outcomes/${encodeURIComponent(outcomeId)}`,
  exportKit: (roomId: string) => `/api/rooms/${encodeURIComponent(roomId)}/export-kit`,
} as const;
