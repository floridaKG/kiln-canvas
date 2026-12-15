/**
 * Authorization and scope tests — the real risk surface.
 *
 * Every case runs through a real MCP client and a real HTTP room server, so the
 * token, the registry gate, the tool handler and the outbound request are all
 * exercised together.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CARD_A1,
  CARD_A2,
  CARD_B1,
  ROOM_A,
  ROOM_B,
  ROOM_B_SECRET,
  startMockRoomServer,
  type MockRoomServer,
} from "../src/testing/fixture-room-server.js";
import { ALL_SCOPES, connectSession, envelopeOf, errorOf, tokenFor } from "./harness.js";

let roomServer: MockRoomServer;

beforeAll(async () => {
  roomServer = await startMockRoomServer();
});

afterAll(async () => {
  await roomServer.close();
});

describe("sponsor-bound reads", () => {
  it("reads the room the token is bound to and echoes the binding", async () => {
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ALL_SCOPES),
    });
    try {
      const result = await session.client.callTool({ name: "read_room", arguments: {} });
      expect(result.isError).toBeFalsy();

      const envelope = envelopeOf(result);
      expect(envelope["ok"]).toBe(true);
      expect(envelope["roomId"]).toBe(ROOM_A);
      expect(envelope["sponsorId"]).toBe("sponsor-ada");

      const data = envelope["data"] as { roomId: string; cards: Array<{ cardId: string }> };
      expect(data.roomId).toBe(ROOM_A);
      expect(data.cards.map((card) => card.cardId)).toEqual([CARD_A1, CARD_A2]);

      // The room server saw exactly one authenticated GET for room A.
      const last = roomServer.requests.at(-1);
      expect(last?.method).toBe("GET");
      expect(last?.path).toBe(`/api/rooms/${ROOM_A}`);
      expect(last?.authorization).toMatch(/^Bearer kiln_v1\./);
    } finally {
      await session.close();
    }
  });

  it("reads a single object, a selection and an accepted export for the token's room", async () => {
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ALL_SCOPES),
    });
    try {
      const object = await session.client.callTool({ name: "read_object", arguments: { objectId: CARD_A1 } });
      expect(envelopeOf(object)["ok"]).toBe(true);

      const selection = await session.client.callTool({ name: "read_selection", arguments: {} });
      const selectionData = envelopeOf(selection)["data"] as { cardIds: string[] };
      expect(selectionData.cardIds).toEqual([CARD_A1, CARD_A2]);

      const kit = await session.client.callTool({ name: "kiln_pull_accepted", arguments: {} });
      const kitData = envelopeOf(kit)["data"] as { cards: Array<{ cardId: string }> };
      expect(kitData.cards.map((card) => card.cardId)).toEqual([CARD_A1, CARD_A2]);
    } finally {
      await session.close();
    }
  });
});

describe("cross-room refusal", () => {
  it("refuses to read another room's object with a room-A token", async () => {
    roomServer.requests.length = 0;
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ALL_SCOPES),
    });
    try {
      const result = await session.client.callTool({ name: "read_object", arguments: { objectId: CARD_B1 } });
      expect(result.isError).toBe(true);
      expect(errorOf(result).code).toBe("not_found");

      // The decisive assertion: no request was ever addressed to room B, so the
      // foreign object was never even fetched.
      expect(roomServer.paths().some((path) => path.includes(ROOM_B))).toBe(false);
      expect(JSON.stringify(result)).not.toContain(ROOM_B_SECRET);
    } finally {
      await session.close();
    }
  });

  it("keeps a room-B token inside room B", async () => {
    roomServer.requests.length = 0;
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_B, ALL_SCOPES, { sponsorId: "sponsor-bob" }),
    });
    try {
      const room = await session.client.callTool({ name: "read_room", arguments: {} });
      const envelope = envelopeOf(room);
      expect(envelope["roomId"]).toBe(ROOM_B);
      expect(envelope["sponsorId"]).toBe("sponsor-bob");

      const foreign = await session.client.callTool({ name: "read_object", arguments: { objectId: CARD_A1 } });
      expect(foreign.isError).toBe(true);
      expect(errorOf(foreign).code).toBe("not_found");

      expect(roomServer.paths().every((path) => path.startsWith(`/api/rooms/${ROOM_B}`))).toBe(true);
      // The foreign card was addressed inside room B (where it does not exist),
      // so no room-A content could come back.
      expect(JSON.stringify(foreign)).not.toContain("Ship the canvas.");
    } finally {
      await session.close();
    }
  });
});

describe("credential refusal", () => {
  it("refuses a session with no token", async () => {
    const session = await connectSession({ roomServerUrl: roomServer.url, token: null });
    try {
      const result = await session.client.callTool({ name: "read_room", arguments: {} });
      expect(result.isError).toBe(true);
      const error = errorOf(result);
      expect(error.code).toBe("unauthorized");
      expect(error.details?.["reason"]).toBe("missing_token");
    } finally {
      await session.close();
    }
  });

  it("refuses an expired token", async () => {
    const now = 5_000;
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ALL_SCOPES, { ttlSeconds: -1, now }),
      now: () => now,
    });
    try {
      const result = await session.client.callTool({ name: "read_room", arguments: {} });
      expect(errorOf(result).details?.["reason"]).toBe("expired");
    } finally {
      await session.close();
    }
  });

  it("refuses a token whose signature does not verify", async () => {
    const valid = tokenFor(ROOM_A, ALL_SCOPES);
    const [prefix, payload] = valid.split(".");
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: `${prefix}.${payload}.deadbeef`,
    });
    try {
      const result = await session.client.callTool({ name: "read_room", arguments: {} });
      expect(errorOf(result).details?.["reason"]).toBe("bad_signature");
    } finally {
      await session.close();
    }
  });

  it("stops working mid-session when the token expires between calls", async () => {
    let now = 1_000;
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ALL_SCOPES, { ttlSeconds: 60, now: 1_000 }),
      now: () => now,
    });
    try {
      const first = await session.client.callTool({ name: "read_room", arguments: {} });
      expect(envelopeOf(first)["ok"]).toBe(true);

      now = 2_000; // token expired 940s ago
      const second = await session.client.callTool({ name: "read_room", arguments: {} });
      expect(second.isError).toBe(true);
      expect(errorOf(second).details?.["reason"]).toBe("expired");
    } finally {
      await session.close();
    }
  });
});

describe("scope enforcement", () => {
  it("denies a write tool to a read-only token and names the missing scope", async () => {
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ["room:read"]),
    });
    try {
      const result = await session.client.callTool({
        name: "propose_revision",
        arguments: { objectId: CARD_A2, baseRevisionId: "rev-a2-1", content: "x", summary: "x" },
      });
      expect(result.isError).toBe(true);
      const error = errorOf(result);
      expect(error.code).toBe("out_of_scope");
      expect(error.details?.["requiredScope"]).toBe("room:write");
      expect(error.details?.["grantedScopes"]).toEqual(["room:read"]);

      // Nothing reached the room server.
      expect(roomServer.paths().some((path) => path.includes("/proposals"))).toBe(false);
    } finally {
      await session.close();
    }
  });

  it("denies request_review without review:request even when room:write is granted", async () => {
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ["room:read", "room:write"]),
    });
    try {
      const result = await session.client.callTool({
        name: "request_review",
        arguments: { objectId: CARD_A2, revisionId: "rev-a2-1" },
      });
      expect(errorOf(result).code).toBe("out_of_scope");
    } finally {
      await session.close();
    }
  });

  it("denies kiln_pull_accepted without export:read", async () => {
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ["room:read"]),
    });
    try {
      const result = await session.client.callTool({ name: "kiln_pull_accepted", arguments: {} });
      expect(errorOf(result).code).toBe("out_of_scope");
    } finally {
      await session.close();
    }
  });
});

describe("identity never comes from arguments", () => {
  it("rejects a call that tries to inject sponsorId into the arguments", async () => {
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ALL_SCOPES),
    });
    try {
      const result = await session.client.callTool({
        name: "read_room",
        arguments: { sponsorId: "sponsor-bob" },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toMatch(/Input validation error/i);
      expect(JSON.stringify(result.content)).toMatch(/sponsorId/);
    } finally {
      await session.close();
    }
  });

  it("rejects a call that tries to name another room in the arguments", async () => {
    roomServer.requests.length = 0;
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ALL_SCOPES),
    });
    try {
      const result = await session.client.callTool({
        name: "read_room",
        arguments: { roomId: ROOM_B },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toMatch(/Input validation error/i);
      expect(roomServer.paths().some((path) => path.includes(ROOM_B))).toBe(false);
    } finally {
      await session.close();
    }
  });
});

describe("stale revisions", () => {
  it("surfaces a 409 from the room server as a structured stale error", async () => {
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ALL_SCOPES),
    });
    try {
      const result = await session.client.callTool({
        name: "propose_revision",
        arguments: {
          objectId: CARD_A2,
          baseRevisionId: "rev-a2-0-does-not-exist",
          content: "new body",
          summary: "stale attempt",
        },
      });
      expect(result.isError).toBe(true);
      const error = errorOf(result);
      expect(error.code).toBe("stale");
      expect(error.details?.["status"]).toBe(409);
    } finally {
      await session.close();
    }
  });

  it("accepts a proposal based on the current accepted revision and attributes it to the sponsor", async () => {
    const session = await connectSession({
      roomServerUrl: roomServer.url,
      token: tokenFor(ROOM_A, ALL_SCOPES),
    });
    try {
      const result = await session.client.callTool({
        name: "propose_revision",
        arguments: {
          objectId: CARD_A2,
          baseRevisionId: "rev-a2-1",
          content: "new body",
          summary: "tighten spacing",
        },
      });
      expect(result.isError).toBeFalsy();
      const data = envelopeOf(result)["data"] as { proposedBy: string; proposedByKind: string };
      expect(data.proposedBy).toBe("sponsor-ada");
      expect(data.proposedByKind).toBe("agent");

      const sent = roomServer.requests.at(-1)?.body as { proposedBy?: { sponsorId?: string } };
      expect(sent.proposedBy?.sponsorId).toBe("sponsor-ada");
    } finally {
      await session.close();
    }
  });
});
