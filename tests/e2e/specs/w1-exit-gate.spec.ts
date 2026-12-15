import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import {
  ROOM_URL,
  createRoom,
  issueAgentToken,
  mcpCallTool,
  mcpInitialize,
  mcpRpc,
  seedRoom,
  type SeededRoom,
} from "./support/kiln.js";

/**
 * W1 exit gate — the negative proofs and the mounted-handler proof, run against a
 * real boot of `apps/server` (REST + WebSocket + SQLite) and the real MCP adapter.
 *
 * These are API-level tests on purpose: an outsider refusal is a property of the
 * HTTP surface, and a browser would only add a way to hide it. The browser
 * suites (realtime sync, reconnect) live in w1-two-browser.spec.ts.
 */

const state: { room: SeededRoom; otherRoom: SeededRoom } = {
  room: undefined as unknown as SeededRoom,
  otherRoom: undefined as unknown as SeededRoom,
};

test.beforeAll(async ({ request }) => {
  state.room = await seedRoom(request, "W1 gate room");
  state.otherRoom = await seedRoom(request, "W1 gate other room");
});

test.describe("W1 exit gate — outsiders", () => {
  test("an anonymous caller cannot read a room", async ({ request }) => {
    const response = await request.get(`${ROOM_URL}/rooms/${state.room.roomId}`);
    expect(response.status()).toBe(401);
  });

  test("an anonymous caller cannot reach the MCP endpoint", async ({ request }) => {
    const { status, body } = await mcpRpc(request, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "outsider", version: "0" },
    });
    expect(status).toBe(401);
    expect(body["jsonrpc"]).toBe("2.0");
    expect((body["error"] as { code?: number } | undefined)?.code).toBe(-32001);
  });

  test("a token for another room is refused by the room API", async ({ request }) => {
    const response = await request.get(`${ROOM_URL}/rooms/${state.room.roomId}`, {
      headers: { authorization: `Bearer ${state.otherRoom.agentToken}` },
    });
    expect(response.status()).toBe(403);
    const body = (await response.json()) as { code?: string; message?: string };
    expect(body.code).toBe("forbidden");
    // The authority names the reason (a room mismatch) without echoing the other
    // room's data, which is the behaviour we want to keep.
    expect(body.message ?? "").toMatch(/room-mismatch|denied/i);
  });

  test("a token for another room cannot read this room through MCP", async ({ request }) => {
    const result = await mcpCallTool(request, "read_room", { roomId: state.room.roomId }, state.otherRoom.agentToken);
    expect(result.isError).toBe(true);
    expect(result.envelope.error?.code).toBe("unauthorized");
    // No room data leaked: the payload is an error, not a room.
    expect(result.envelope.output).toBeUndefined();
  });

  test("a token for another room cannot read its own room through this adapter either", async ({ request }) => {
    const result = await mcpCallTool(
      request,
      "read_room",
      { roomId: state.otherRoom.roomId },
      state.otherRoom.agentToken,
    );
    // The adapter is bound to the token's room, so this is the *right* room for
    // that token and must succeed — proving the refusal above was about the room,
    // not about the token being unusable.
    expect(result.isError).toBeFalsy();
    expect(result.envelope.output?.["roomId"]).toBe(state.otherRoom.roomId);
  });
});

test.describe("W1 exit gate — promotion stays human", () => {
  test("there is no approval tool on the MCP surface", async ({ request }) => {
    await mcpInitialize(request, state.room.agentToken);
    const { body } = await mcpRpc(request, "tools/list", {}, state.room.agentToken);
    const tools = ((body["result"] as { tools?: Array<{ name: string }> } | undefined)?.tools ?? []).map(
      (tool) => tool.name,
    );
    expect(tools).toHaveLength(14);
    for (const name of tools) {
      expect(name).not.toMatch(/approve|decline|restore|merge/i);
    }
  });

  test("an agent cannot record an approval decision even holding every scope", async ({ request }) => {
    const room = await createRoom(request, "W1 promotion room");
    const brief = await request.post(`${ROOM_URL}/rooms/${room.room.id}/cards`, {
      headers: { authorization: `Bearer ${room.token}` },
      data: {
        content: {
          type: "brief",
          title: "Promotion probe",
          bodyMarkdown: "",
          goals: [],
          constraints: [],
          openQuestions: [],
        },
        x: 0,
        y: 0,
        width: 320,
        height: 240,
        zIndex: 1,
      },
    });
    expect(brief.ok()).toBeTruthy();
    const card = (await brief.json()) as { id: string };

    const history = await request.get(`${ROOM_URL}/rooms/${room.room.id}/history`, {
      headers: { authorization: `Bearer ${room.token}` },
    });
    expect(history.ok()).toBeTruthy();
    const snapshot = await request.get(`${ROOM_URL}/rooms/${room.room.id}`, {
      headers: { authorization: `Bearer ${room.token}` },
    });
    const roomBody = (await snapshot.json()) as { cards?: Array<{ id: string }> };
    expect(roomBody.cards?.some((entry) => entry.id === card.id)).toBe(true);

    // Every scope an agent could ever be granted, including the promotion ones.
    const agent = await issueAgentToken(
      request,
      room.room.id,
      room.token,
      ["room:read", "object:read", "object:write", "revision:propose", "revision:approve", "revision:decline"],
      "would-be-approver",
    );

    const decision = await request.post(`${ROOM_URL}/rooms/${room.room.id}/decisions`, {
      headers: { authorization: `Bearer ${agent.token}` },
      data: {
        objectId: card.id,
        revisionId: (await headRevision(request, room.room.id, room.token, card.id)) ?? "rev_missing001",
        baseRevisionId: (await headRevision(request, room.room.id, room.token, card.id)) ?? "rev_missing001",
        kind: "approve",
        rationale: "agent trying to promote itself",
      },
    });
    expect(decision.status()).toBe(403);
    const body = (await decision.json()) as { message?: string };
    expect(JSON.stringify(body)).toMatch(/human|approve|denied/i);
  });
});

test.describe("W1 exit gate — the mounted MCP surface", () => {
  test("initializes with the real server name", async ({ request }) => {
    const init = await mcpInitialize(request, state.room.agentToken);
    const result = init["result"] as { serverInfo?: { name?: string }; protocolVersion?: string } | undefined;
    expect(result?.serverInfo?.name).toBe("kiln-mcp-server");
    expect(result?.protocolVersion).toBeTruthy();
  });

  test("lists the fourteen composed tools", async ({ request }) => {
    await mcpInitialize(request, state.room.agentToken);
    const { body } = await mcpRpc(request, "tools/list", {}, state.room.agentToken);
    const tools = ((body["result"] as { tools?: Array<{ name: string }> } | undefined)?.tools ?? []).map(
      (tool) => tool.name,
    );
    expect(tools.sort()).toEqual(
      [
        "comment_pin",
        "kiln_pull_accepted",
        "place_card_beside",
        "propose_revision",
        "propose_ripple",
        "read_attention",
        "read_compare",
        "read_object",
        "read_outcome",
        "read_room",
        "read_selection",
        "record_review_verdict",
        "reply_comment",
        "request_review",
      ].sort(),
    );
  });

  test("read_room returns the token's room index and its sponsors", async ({ request }) => {
    const result = await mcpCallTool(request, "read_room", { roomId: state.room.roomId }, state.room.agentToken);
    expect(result.isError).toBe(false);
    expect(result.envelope.ok).toBe(true);

    // The compact index: the token's room, one row per card, and the sponsors.
    expect(result.envelope.output?.["mode"]).toBe("compact");
    const cards = result.envelope.output?.["cards"] as Array<{ id: string }>;
    const sponsors = result.envelope.output?.["sponsors"] as Array<{ id: string }>;

    expect(result.envelope.output?.["roomId"]).toBe(state.room.roomId);
    expect(cards.some((card) => card.id === state.room.briefObjectId)).toBe(true);
    // Scoped to the sponsor: the owner is present, the other room's owner is not.
    expect(sponsors.some((sponsor) => sponsor.id === state.room.ownerSponsorId)).toBe(true);
    expect(sponsors.some((sponsor) => sponsor.id === state.otherRoom.ownerSponsorId)).toBe(false);
  });

  test("place_card_beside creates a card whose revision link is real", async ({ request }) => {
    const placed = await mcpCallTool(
      request,
      "place_card_beside",
      { roomId: state.room.roomId, besideObjectId: state.room.briefObjectId, type: "tasks", offset: { x: 24, y: 0 } },
      state.room.agentToken,
    );
    expect(placed.envelope.ok).toBe(true);
    const createdCard = placed.envelope.output?.["card"] as { id: string; type: string; x: number };
    expect(createdCard.type).toBe("tasks");

    // Cross-check against a second read, not against the response echo.
    const readBack = await mcpCallTool(request, "read_object", { objectId: createdCard.id }, state.room.agentToken, 9);
    const card = readBack.envelope.output?.["card"] as { id: string; x: number };
    expect(card.id).toBe(createdCard.id);
    expect(card.x).toBe(createdCard.x);

    const headRevisionId = readBack.envelope.output?.["headRevisionId"] as string;
    const revisions = readBack.envelope.output?.["revisions"] as Array<{
      revisionId: string;
      objectId: string;
      seq: number;
      parentRevisionId: string | null;
    }>;
    expect(headRevisionId).toBeTruthy();
    expect(revisions).toHaveLength(1);
    expect(revisions[0]?.revisionId).toBe(headRevisionId);
    expect(revisions[0]?.objectId).toBe(createdCard.id);
    expect(revisions[0]?.seq).toBe(1);
    expect(revisions[0]?.parentRevisionId).toBeNull();
  });

  test("read_selection returns only the requested cards of this room", async ({ request }) => {
    const result = await mcpCallTool(
      request,
      "read_selection",
      { roomId: state.room.roomId, objectIds: [state.room.briefObjectId] },
      state.room.agentToken,
    );
    expect(result.envelope.ok).toBe(true);
    const cards = result.envelope.output?.["cards"] as Array<{ id: string }>;
    expect(cards.map((card) => card.id)).toEqual([state.room.briefObjectId]);
  });
});

async function headRevision(
  request: APIRequestContext,
  roomId: string,
  token: string,
  objectId: string,
): Promise<string | null> {
  const response = await request.get(`${ROOM_URL}/rooms/${roomId}/history`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!response.ok()) return null;
  const history = (await response.json()) as {
    revisions?: Array<{ revisionId: string; objectId: string; seq: number }>;
  };
  const forObject = (history.revisions ?? [])
    .filter((revision) => revision.objectId === objectId)
    .sort((a, b) => a.seq - b.seq);
  return forObject.at(-1)?.revisionId ?? null;
}
