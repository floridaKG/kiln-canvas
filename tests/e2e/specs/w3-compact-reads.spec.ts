import { expect, test, type APIRequestContext } from "@playwright/test";
import {
  AGENT_SCOPES,
  ROOM_URL,
  createRoom,
  issueAgentToken,
  mcpCallTool,
  mcpInitialize,
} from "./support/kiln.js";

/**
 * W3 — B12: a real room stops flooding an agent's context.
 *
 * Everything here runs against the real authority and its mounted MCP handler.
 * The measurement that matters is bytes of tool result, because that is what the
 * agent pays for on every turn: the compact index must be materially smaller than
 * the snapshot it replaces, and `since=<seq>` must return only what changed.
 */

interface Seeded {
  roomId: string;
  token: string;
  cardIds: string[];
}

/** A body of realistic size: the snapshot's bulk is card content, not ids. */
const BODY = Array.from(
  { length: 40 },
  (_, line) => `Constraint ${line + 1}: the shared canvas is the product, and every panel must stay legible at 50% zoom.`,
).join("\n");

async function createBrief(request: APIRequestContext, roomId: string, token: string, title: string): Promise<string> {
  const response = await request.post(`${ROOM_URL}/rooms/${roomId}/cards`, {
    headers: { authorization: `Bearer ${token}` },
    data: {
      content: {
        type: "brief",
        title,
        bodyMarkdown: BODY,
        goals: [
          { id: "itm_goal0001", label: "Sync two browsers", done: false },
          { id: "itm_goal0002", label: "Land a proposal", done: false },
        ],
        constraints: [{ id: "itm_con0001", label: "No horizontal scroll", done: false }],
        openQuestions: [{ id: "itm_qst0001", label: "Who owns the export?", done: false }],
      },
      x: 40,
      y: 40,
      width: 360,
      height: 240,
      zIndex: 1,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

/** A room with eight content-heavy cards, read by an agent token. */
async function seedRoom(request: APIRequestContext): Promise<Seeded> {
  const created = await createRoom(request, "B12 compact reads");
  const cardIds: string[] = [];
  for (let index = 0; index < 8; index += 1) {
    cardIds.push(await createBrief(request, created.room.id, created.token, `Brief ${index + 1}`));
  }
  const agent = await issueAgentToken(request, created.room.id, created.token, AGENT_SCOPES, "b12-agent");
  return { roomId: created.room.id, token: agent.token, cardIds };
}

interface Envelope {
  ok: boolean;
  output?: Record<string, unknown>;
  error?: { code: string; message: string };
}

test.describe("W3 — compact agent reads (B12)", () => {
  test("the index is materially smaller than the snapshot it replaces", async ({ request }) => {
    const seeded = await seedRoom(request);
    await mcpInitialize(request, seeded.token);

    const compact = await mcpCallTool(request, "read_room", { roomId: seeded.roomId }, seeded.token);
    expect(compact.envelope.ok, compact.text).toBe(true);
    const index = compact.envelope.output as unknown as {
      mode: string;
      seq: number;
      cards: Array<Record<string, unknown>>;
    };
    expect(index.mode).toBe("compact");
    expect(index.cards).toHaveLength(seeded.cardIds.length);
    for (const card of index.cards) {
      expect(Object.keys(card).sort()).toEqual(
        ["headRevisionId", "id", "myAttentionCount", "seq", "stale", "title", "type"].sort(),
      );
    }

    const full = await mcpCallTool(request, "read_room", { roomId: seeded.roomId, full: true }, seeded.token);
    expect(full.envelope.ok, full.text).toBe(true);
    const snapshot = full.envelope.output as unknown as { mode: string; cards: unknown[] };
    expect(snapshot.mode).toBe("full");
    expect(snapshot.cards).toHaveLength(seeded.cardIds.length);

    const compactBytes = Buffer.byteLength(compact.text, "utf8");
    const fullBytes = Buffer.byteLength(full.text, "utf8");
    // eslint-disable-next-line no-console -- the two numbers are the point of the row
    console.log(`B12 bytes: compact=${compactBytes} full=${fullBytes} ratio=${(compactBytes / fullBytes).toFixed(3)}`);

    expect(compactBytes).toBeLessThan(fullBytes / 2);
    // The index carries no card content: the seeded body never reaches the model.
    expect(compact.text).not.toContain("the shared canvas is the product");
    expect(compact.text).not.toContain("bodyMarkdown");
  });

  test("since=<seq> returns only the cards that changed after that sequence", async ({ request }) => {
    const created = await createRoom(request, "B12 delta reads");
    const first = await createBrief(request, created.room.id, created.token, "First brief");
    const agent = await issueAgentToken(request, created.room.id, created.token, AGENT_SCOPES, "b12-delta");
    await mcpInitialize(request, agent.token);

    const initial = await mcpCallTool(request, "read_room", { roomId: created.room.id }, agent.token);
    const head = (initial.envelope.output as { seq: number }).seq;
    expect(head).toBeGreaterThan(0);

    const second = await createBrief(request, created.room.id, created.token, "Second brief");

    const delta = await mcpCallTool(request, "read_room", { roomId: created.room.id, since: head }, agent.token);
    expect(delta.envelope.ok, delta.text).toBe(true);
    const output = delta.envelope.output as unknown as { cards: Array<{ id: string }>; seq: number };
    expect(output.cards.map((card) => card.id)).toEqual([second]);
    expect(output.seq).toBeGreaterThan(head);

    // At the head there is nothing left to read.
    const empty = await mcpCallTool(
      request,
      "read_room",
      { roomId: created.room.id, since: output.seq },
      agent.token,
    );
    expect((empty.envelope.output as unknown as { cards: unknown[] }).cards).toEqual([]);

    // The card the caller already saw is still reachable by id, one read at a time.
    const object = await mcpCallTool(request, "read_object", { objectId: first }, agent.token);
    expect(object.envelope.ok, object.text).toBe(true);
  });

  test("a room id in the arguments never widens the read", async ({ request }) => {
    const mine = await seedRoom(request);
    const other = await createRoom(request, "B12 other room");
    await mcpInitialize(request, mine.token);

    const refused = await mcpCallTool(request, "read_room", { roomId: other.room.id }, mine.token);
    expect(refused.envelope.ok).toBe(false);
    expect(refused.envelope.error?.code).toBe("unauthorized");
    expect(refused.text).not.toContain(other.room.id);
  });
});
