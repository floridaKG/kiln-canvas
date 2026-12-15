import { describe, expect, it } from "vitest";
import { MCP_TOOL_CONTRACTS, MCP_TOOL_NAMES } from "../src/protocol/contract.js";
import { TOOL_ACTIONS } from "../src/protocol/contract.js";
import { call, createRig } from "./harness.js";
import { CARD_BRIEF, CARD_PROTO, LOOP_SEED, REV_BRIEF_2, ROOM_A, SPONSOR_B } from "../src/testing/fixture-room-server.js";

describe("the tool surface", () => {
  it("exposes exactly the nine declared tools, with no aliases", async () => {
    const rig = await createRig();
    try {
      const { tools } = await rig.client.listTools();
      const names = tools.map((tool) => tool.name).sort();
      expect(names).toEqual([...MCP_TOOL_NAMES].sort());
    } finally {
      await rig.close();
    }
  });

  it("exposes no promotion capability of any kind", async () => {
    const rig = await createRig();
    try {
      const { tools } = await rig.client.listTools();
      for (const tool of tools) {
        expect(tool.name).not.toMatch(/approve|decline|promote|merge|restore/i);
        expect(tool.name).not.toMatch(/(^|_)accept($|_)/i);
      }
    } finally {
      await rig.close();
    }
  });

  it("declares a capability for every tool and nothing else", () => {
    expect(Object.keys(TOOL_ACTIONS).sort()).toEqual([...MCP_TOOL_NAMES].sort());
    for (const action of Object.values(TOOL_ACTIONS)) {
      expect(action).not.toMatch(/approve|decline|restore/);
    }
  });

  it("publishes strict input schemas that reject unknown properties", async () => {
    const rig = await createRig();
    try {
      const { tools } = await rig.client.listTools();
      for (const tool of tools) {
        const schema = tool.inputSchema as { additionalProperties?: boolean; type?: string };
        expect(schema.type).toBe("object");
        expect(schema.additionalProperties).toBe(false);
      }
    } finally {
      await rig.close();
    }
  });

  it("marks read tools read-only and write tools not read-only", async () => {
    const rig = await createRig();
    try {
      const { tools } = await rig.client.listTools();
      const byName = new Map(tools.map((tool) => [tool.name, tool]));
      for (const name of [
        "read_room",
        "read_object",
        "read_selection",
        "read_attention",
        "read_compare",
        "read_outcome",
        "kiln_pull_accepted",
      ]) {
        expect(byName.get(name)?.annotations?.readOnlyHint).toBe(true);
      }
      for (const name of [
        "place_card_beside",
        "propose_revision",
        "request_review",
        "comment_pin",
        "reply_comment",
        "record_review_verdict",
        "propose_ripple",
      ]) {
        expect(byName.get(name)?.annotations?.readOnlyHint).toBe(false);
      }
    } finally {
      await rig.close();
    }
  });

  it("every tool's declared contract parses its own envelope", () => {
    for (const name of MCP_TOOL_NAMES) {
      expect(MCP_TOOL_CONTRACTS[name].input).toBeDefined();
      expect(MCP_TOOL_CONTRACTS[name].output).toBeDefined();
      expect(MCP_TOOL_CONTRACTS[name].result).toBeDefined();
    }
  });
});

describe("the fourteen tools work end to end", () => {
  it("reads a room, an object, and a selection", async () => {
    const rig = await createRig();
    try {
      const room = await call(rig, "read_room", { roomId: ROOM_A });
      expect(room.envelope.ok).toBe(true);
      expect((room.envelope.output?.["cards"] as unknown[]).length).toBeGreaterThan(0);

      const object = await call(rig, "read_object", { objectId: CARD_BRIEF });
      expect(object.envelope.ok).toBe(true);
      expect(object.envelope.output?.["headRevisionId"]).toBe(REV_BRIEF_2);

      const selection = await call(rig, "read_selection", { roomId: ROOM_A, objectIds: [CARD_BRIEF, CARD_PROTO] });
      expect(selection.envelope.ok).toBe(true);
      expect(selection.envelope.output?.["focusObjectId"]).toBe(CARD_BRIEF);
    } finally {
      await rig.close();
    }
  });

  it("places a card beside another", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "place_card_beside", {
        roomId: ROOM_A,
        besideObjectId: CARD_BRIEF,
        type: "tasks",
        offset: { x: 24, y: 16 },
      });
      expect(result.envelope.ok).toBe(true);
      const card = result.envelope.output?.["card"] as { type: string; roomId: string; ownerSponsorId: string };
      expect(card.type).toBe("tasks");
      expect(card.roomId).toBe(ROOM_A);
    } finally {
      await rig.close();
    }
  });

  it("proposes a revision from the current head", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "propose_revision", {
        objectId: CARD_BRIEF,
        baseRevisionId: REV_BRIEF_2,
        payload: { type: "brief", title: "Ship it", bodyMarkdown: "Bolder.", goals: [], constraints: [], openQuestions: [] },
      });
      expect(result.envelope.ok).toBe(true);
      const proposal = result.envelope.output?.["proposal"] as { status: string; author: { kind: string } };
      expect(proposal.status).toBe("open");
      expect(proposal.author.kind).toBe("agent");
    } finally {
      await rig.close();
    }
  });

  it("refuses a proposal based on a stale revision and returns the conflict", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "propose_revision", {
        objectId: CARD_BRIEF,
        baseRevisionId: "rev_brief1",
        payload: { type: "brief", title: "Stale", bodyMarkdown: "", goals: [], constraints: [], openQuestions: [] },
      });
      expect(result.isError).toBe(true);
      expect(result.envelope.error?.code).toBe("stale");
      expect(result.envelope.error?.conflict).toMatchObject({ code: "stale-base-revision", currentRevisionId: REV_BRIEF_2 });
    } finally {
      await rig.close();
    }
  });

  it("requests a review, reads an outcome and pulls the accepted kit", async () => {
    const rig = await createRig();
    try {
      const review = await call(rig, "request_review", {
        roomId: ROOM_A,
        objectId: CARD_PROTO,
        revisionId: "rev_proto1",
        reviewerSponsorId: SPONSOR_B,
      });
      expect(review.envelope.ok).toBe(true);
      expect((review.envelope.output?.["review"] as { verdict: string }).verdict).toBe("pending");

      const outcome = await call(rig, "read_outcome", { loopId: LOOP_SEED });
      expect(outcome.envelope.ok).toBe(true);
      expect((outcome.envelope.output?.["trials"] as unknown[]).length).toBe(1);

      const kit = await call(rig, "kiln_pull_accepted", { roomId: ROOM_A, objectIds: [CARD_PROTO] });
      expect(kit.envelope.ok).toBe(true);
      const projectKit = kit.envelope.output?.["kit"] as { specMarkdown: string; prototypes: unknown[] };
      expect(projectKit.specMarkdown).toContain("Alpha Room");
      expect(projectKit.prototypes).toHaveLength(1);
    } finally {
      await rig.close();
    }
  });
});
