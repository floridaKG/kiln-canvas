/**
 * Input validation: malformed and extra fields must be refused, never coerced
 * and never forwarded to the room server.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CARD_A2, ROOM_A, startMockRoomServer, type MockRoomServer } from "../src/testing/fixture-room-server.js";
import { ALL_SCOPES, connectSession, tokenFor } from "./harness.js";

let roomServer: MockRoomServer;

beforeAll(async () => {
  roomServer = await startMockRoomServer();
});

afterAll(async () => {
  await roomServer.close();
});

async function callRaw(name: string, args: Record<string, unknown>) {
  const session = await connectSession({
    roomServerUrl: roomServer.url,
    token: tokenFor(ROOM_A, ALL_SCOPES),
  });
  try {
    return await session.client.callTool({ name, arguments: args });
  } finally {
    await session.close();
  }
}

function textOf(result: unknown): string {
  return JSON.stringify((result as { content?: unknown }).content ?? "");
}

describe("malformed input", () => {
  it("rejects a non-string objectId", async () => {
    roomServer.requests.length = 0;
    const result = await callRaw("read_object", { objectId: 123 });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(result)).toMatch(/Input validation error/i);
    expect(roomServer.requests).toHaveLength(0);
  });

  it("rejects an empty objectId", async () => {
    const result = await callRaw("read_object", { objectId: "" });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(result)).toMatch(/Input validation error/i);
  });

  it("rejects an unknown card kind", async () => {
    const result = await callRaw("place_card_beside", {
      besideObjectId: CARD_A2,
      kind: "invoice",
      title: "nope",
      content: "nope",
    });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(result)).toMatch(/Input validation error/i);
  });

  it("rejects a side value outside the spatial enum", async () => {
    const result = await callRaw("place_card_beside", {
      besideObjectId: CARD_A2,
      side: "diagonal",
      kind: "brief",
      title: "nope",
      content: "nope",
    });
    expect((result as { isError?: boolean }).isError).toBe(true);
  });

  it("rejects arguments for a tool that takes none", async () => {
    const result = await callRaw("read_selection", { objectId: CARD_A2 });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(result)).toMatch(/Input validation error/i);
  });
});

describe("extra fields", () => {
  it("rejects an unexpected top-level field instead of ignoring it", async () => {
    roomServer.requests.length = 0;
    const result = await callRaw("read_room", { extra: true });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(result)).toMatch(/Input validation error/i);
    expect(roomServer.requests).toHaveLength(0);
  });

  it("rejects identity fields smuggled into a write call", async () => {
    roomServer.requests.length = 0;
    const result = await callRaw("propose_revision", {
      objectId: CARD_A2,
      baseRevisionId: "rev-a2-1",
      content: "x",
      summary: "x",
      sponsorId: "sponsor-bob",
      roomId: "room-beta",
    });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(result)).toMatch(/Input validation error/i);
    expect(roomServer.requests).toHaveLength(0);
  });

  it("rejects a nested field the schema does not declare", async () => {
    const result = await callRaw("kiln_pull_accepted", { objectIds: [CARD_A2], force: true });
    expect((result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(result)).toMatch(/Input validation error/i);
  });
});
