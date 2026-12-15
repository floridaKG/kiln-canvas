import { describe, expect, it } from "vitest";
import { call, createRig } from "./harness.js";
import { CARD_BRIEF, ROOM_A } from "../src/testing/fixture-room-server.js";

/**
 * Malformed input is refused at the MCP edge: the SDK rejects unknown keys and
 * the registry re-validates with the protocol schema. Nothing reaches the room
 * server, so a malformed call can never be half-executed.
 */
describe("malformed input", () => {
  const cases: Array<{ name: string; tool: string; args: Record<string, unknown> }> = [
    { name: "missing required roomId", tool: "read_room", args: {} },
    { name: "wrong id shape", tool: "read_room", args: { roomId: "room-alpha" } },
    { name: "object id that is a card slug", tool: "read_object", args: { objectId: "card-brief-a" } },
    { name: "empty selection", tool: "read_selection", args: { roomId: ROOM_A, objectIds: [] } },
    {
      name: "non-finite offset",
      tool: "place_card_beside",
      args: { roomId: ROOM_A, besideObjectId: CARD_BRIEF, type: "brief", offset: { x: Number.NaN, y: 0 } },
    },
    {
      name: "unknown card type",
      tool: "place_card_beside",
      args: { roomId: ROOM_A, besideObjectId: CARD_BRIEF, type: "epic", offset: { x: 1, y: 1 } },
    },
    {
      name: "proposal without payload",
      tool: "propose_revision",
      args: { objectId: CARD_BRIEF, baseRevisionId: "rev_brief2" },
    },
    { name: "loop id of the wrong kind", tool: "read_outcome", args: { loopId: "obj_brief1" } },
  ];

  for (const testCase of cases) {
    it(`refuses ${testCase.name}`, async () => {
      const rig = await createRig();
      try {
        const result = await call(rig, testCase.tool, testCase.args);
        expect(result.isError).toBe(true);
        // Either the SDK's input validation or the registry's re-validation.
        expect(["invalid", "internal"]).toContain(result.envelope.error?.code);
        expect(rig.roomServer.requests.length).toBe(0);
      } finally {
        await rig.close();
      }
    });
  }

  it("refuses a tool that does not exist", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "approve_revision", {});
      expect(result.isError).toBe(true);
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });

  it("refuses an extra field on a valid call", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A, includePrivate: true });
      expect(result.envelope.error?.code).toBe("invalid");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });
});
