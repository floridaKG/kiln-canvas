import { expect, type APIRequestContext } from "@playwright/test";
import { ROOM_URL } from "./kiln.js";

/**
 * The moves the hero journey makes that no existing helper covered: the autoresearch
 * loop, the stale ripple, review and decision, and the reads the UI is supposed to
 * mirror (frontier, history, compare, the export kit).
 *
 * Each call fails with the server's own words, so a red assertion names the endpoint
 * rather than a selector that merely went missing.
 */

export interface RestOptions {
  token?: string;
  data?: unknown;
  /** Statuses the caller accepts; anything else is a failure with the body attached. */
  expect?: number[];
}

export async function rest<T = unknown>(
  request: APIRequestContext,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  options: RestOptions = {},
): Promise<T> {
  const response = await request.fetch(`${ROOM_URL}${path}`, {
    method,
    headers: options.token === undefined ? {} : { authorization: `Bearer ${options.token}` },
    ...(options.data === undefined ? {} : { data: options.data }),
  });
  const text = await response.text();
  const allowed = options.expect ?? [200, 201];
  if (!allowed.includes(response.status())) {
    throw new Error(`${method} ${path} answered ${response.status()}: ${text.slice(0, 500)}`);
  }
  return (text.length === 0 ? null : JSON.parse(text)) as T;
}

export interface RoomSnapshot {
  room: { id: string; name: string };
  sponsors: Array<{ id: string; displayName: string; badge: string }>;
  cards: Array<{ id: string; type: string; title: string }>;
  edges: Array<{
    id: string;
    relation: string;
    from: { kind: string; objectId: string; revisionId?: string };
    to: { kind: string; objectId: string; revisionId?: string };
  }>;
  stale: Array<{ edgeId: string; objectId: string; sourceObjectId: string; staleSinceRevisionId: string }>;
  loops?: Array<{ id: string; objectId: string; bestScore: number | null; bestVariantId: string | null }>;
  state?: { stateSeq: number; entries: Record<string, { value: unknown }> };
}

export function readSnapshot(request: APIRequestContext, roomId: string, token: string) {
  return rest<RoomSnapshot>(request, "GET", `/rooms/${roomId}`, { token });
}

export interface CardPayload {
  type: string;
  title: string;
  [key: string]: unknown;
}

export async function placeCard(
  request: APIRequestContext,
  roomId: string,
  token: string,
  content: CardPayload,
  position: { x: number; y: number; width?: number; height?: number; zIndex?: number },
): Promise<{ id: string }> {
  return rest(request, "POST", `/rooms/${roomId}/cards`, {
    token,
    data: {
      content,
      x: position.x,
      y: position.y,
      width: position.width ?? 360,
      height: position.height ?? 260,
      zIndex: position.zIndex ?? 1,
    },
  });
}

export async function headRevision(
  request: APIRequestContext,
  roomId: string,
  objectId: string,
  token: string,
): Promise<string> {
  const history = await rest<{ headRevisionId: string | null }>(
    request,
    "GET",
    `/rooms/${roomId}/cards/${objectId}/history`,
    { token },
  );
  if (history.headRevisionId === null) throw new Error(`${objectId} has no head revision`);
  return history.headRevisionId;
}

export async function landRevision(
  request: APIRequestContext,
  roomId: string,
  objectId: string,
  token: string,
  payload: CardPayload,
  baseRevisionId: string,
): Promise<{ revisionId: string; parentRevisionId: string | null }> {
  return rest(request, "POST", `/rooms/${roomId}/cards/${objectId}/revisions`, {
    token,
    data: { payload, baseRevisionId },
  });
}

/** The typed causal edge the board draws: brief → prototype, pinned to a revision. */
export function createEdge(
  request: APIRequestContext,
  roomId: string,
  token: string,
  input: {
    relation: "drives" | "revises" | "verifies" | "merges";
    from: { kind: "object"; objectId: string } | { kind: "revision"; objectId: string; revisionId: string };
    to: { kind: "object"; objectId: string } | { kind: "revision"; objectId: string; revisionId: string };
    rationale?: string;
  },
) {
  return rest<{ id: string; relation: string }>(request, "POST", `/rooms/${roomId}/edges`, {
    token,
    data: input,
  });
}

/** One click on a moved brief: the authority drafts a ripple for every stale dependent. */
export function forwardRipple(
  request: APIRequestContext,
  roomId: string,
  token: string,
  sourceObjectId: string,
  sourceRevisionId: string,
) {
  return rest<{ drafted: Array<{ objectId: string; proposalId?: string }> }>(
    request,
    "POST",
    `/rooms/${roomId}/ripples/forward`,
    { token, data: { sourceObjectId, sourceRevisionId }, expect: [200, 201] },
  );
}

export interface Loop {
  id: string;
  metricName: string;
  bestScore: number | null;
  bestVariantId: string | null;
  iterationBudget: number;
}

export function startLoop(
  request: APIRequestContext,
  roomId: string,
  token: string,
  objectId: string,
  metricName = "conversion",
  iterationBudget = 12,
) {
  return rest<{ loop: Loop }>(request, "POST", `/rooms/${roomId}/loops`, {
    token,
    data: { objectId, metricName, direction: "maximize", iterationBudget },
  });
}

export interface RaceCandidate {
  variant: { id: string; direction: { label: string } };
  run: { id: string; status: string; score: number | null };
  trial: { id: string; score: number | null };
  source: { html: string; css: string; js: string };
}

export function raceLoop(
  request: APIRequestContext,
  roomId: string,
  token: string,
  loopId: string,
  count = 3,
) {
  return rest<{ loop: Loop; variants: RaceCandidate[] }>(
    request,
    "POST",
    `/rooms/${roomId}/loops/${loopId}/race`,
    { token, data: { count } },
  );
}

export interface FrontierPoint {
  variantId: string;
  trialSeq: number;
  score: number;
  bestSoFar: number;
  parentVariantId: string | null;
}

export function readFrontier(
  request: APIRequestContext,
  roomId: string,
  token: string,
  loopId: string,
) {
  return rest<{ points: FrontierPoint[]; bestScore: number | null; bestVariantId: string | null }>(
    request,
    "GET",
    `/rooms/${roomId}/loops/${loopId}/frontier`,
    { token },
  );
}

export async function pinComment(
  request: APIRequestContext,
  roomId: string,
  token: string,
  anchor: { x: number; y: number; objectId: string; revisionId: string },
  body: string,
  parentCommentId: string | null = null,
): Promise<{ id: string }> {
  return rest(request, "POST", `/rooms/${roomId}/comments`, {
    token,
    data: { anchor, body, parentCommentId },
  });
}

export async function requestReview(
  request: APIRequestContext,
  roomId: string,
  token: string,
  objectId: string,
  revisionId: string,
  reviewerSponsorId: string,
): Promise<{ id: string; verdict: string }> {
  return rest(request, "POST", `/rooms/${roomId}/reviews`, {
    token,
    data: { objectId, revisionId, reviewerSponsorId },
  });
}

export function answerReview(
  request: APIRequestContext,
  roomId: string,
  token: string,
  reviewId: string,
  verdict: "approved" | "changes_suggested",
  findings: Array<{ severity: "blocking" | "major" | "minor" | "nit"; message: string; selector?: string }> = [],
) {
  return rest<{ id: string; verdict: string }>(request, "PATCH", `/rooms/${roomId}/reviews/${reviewId}`, {
    token,
    data: { verdict, findings },
  });
}

export function decide(
  request: APIRequestContext,
  roomId: string,
  token: string,
  input: {
    objectId: string;
    revisionId: string;
    baseRevisionId: string;
    kind: "approve" | "decline" | "restore";
    rationale: string;
    proposalId?: string;
  },
) {
  return rest<{ id: string; kind: string }>(request, "POST", `/rooms/${roomId}/decisions`, {
    token,
    data: input,
  });
}

export function compare(
  request: APIRequestContext,
  roomId: string,
  token: string,
  query: { objectId: string; leftRevisionId: string; rightRevisionId: string } | { proposalId: string },
) {
  const params = new URLSearchParams(
    "proposalId" in query
      ? { proposalId: query.proposalId }
      : {
          objectId: query.objectId,
          leftRevisionId: query.leftRevisionId,
          rightRevisionId: query.rightRevisionId,
        },
  );
  return rest<{
    objectId: string;
    left?: { revisionId: string };
    right?: { revisionId: string };
    baseRevision?: { revisionId: string };
    proposal?: { id: string };
    diff?: { type: string; entries: Array<{ kind: string; path: string }> };
  }>(request, "GET", `/rooms/${roomId}/compare?${params.toString()}`, { token });
}

export function readHistory(request: APIRequestContext, roomId: string, token: string) {
  return rest<{
    revisions: Array<{ revisionId: string; objectId: string; seq: number }>;
    decisions: Array<{ id: string; kind: string }>;
    reviews: Array<{ id: string; status: string }>;
  }>(request, "GET", `/rooms/${roomId}/history`, { token });
}

export async function screenshotBytes(
  request: APIRequestContext,
  roomId: string,
  token: string,
  objectId: string,
  revisionId: string,
): Promise<{ bytes: number; contentType: string | null }> {
  const response = await request.get(
    `${ROOM_URL}/rooms/${roomId}/cards/${objectId}/revisions/${revisionId}/screenshot?viewport=desktop`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  expect(response.status(), `screenshot for ${revisionId}`).toBe(200);
  const body = await response.body();
  return { bytes: body.byteLength, contentType: response.headers()["content-type"] ?? null };
}
