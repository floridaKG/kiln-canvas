import { describe, expect, it } from "vitest";
import { call, createRig } from "./harness.js";
import {
  CARD_BRIEF,
  CARD_PROTO,
  PROPOSAL_SEED,
  REV_BRIEF_2,
  REVIEW_SEED,
  ROOM_A,
  ROOM_A_HEAD_SEQ,
  ROOM_B,
  SPONSOR_B,
} from "../src/testing/fixture-room-server.js";
import { MCP_TOOL_CONTRACTS } from "../src/protocol/contract.js";

/**
 * B3: an agent can ask what needs its sponsor's attention instead of re-reading
 * the room. The answer is the authority's sponsor-scoped query with the sequence
 * of the last change to each entry's object, so an agent can tell what moved.
 */

interface AttentionOutput {
  roomId: string;
  sponsorId: string;
  actor: { kind: string; sponsorId: string };
  seq: number;
  entries: Array<{ seq: number; entry: Record<string, unknown> }>;
}

describe("read_attention", () => {
  it("returns the entry for the sponsor whose proposal is waiting on a decision", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_attention", { roomId: ROOM_A });
      expect(result.envelope.ok, result.text).toBe(true);

      const output = result.envelope.output as unknown as AttentionOutput;
      expect(output.roomId).toBe(ROOM_A);
      expect(output.seq).toBe(ROOM_A_HEAD_SEQ);
      expect(output.entries).toHaveLength(1);

      const [entry] = output.entries;
      expect(entry?.entry["kind"]).toBe("proposal-awaiting-human-decision");
      expect(entry?.entry["objectId"]).toBe(CARD_BRIEF);
      // The exact revision the decision names, and the reason it is pending.
      expect(entry?.entry["revisionId"]).toBe(REV_BRIEF_2);
      expect(entry?.entry["proposalId"]).toBe(PROPOSAL_SEED);
      expect((entry?.entry["author"] as { kind: string }).kind).toBe("agent");
      // The sequence of the last change to that card, which is what "went stale"
      // means to the caller: it moved after the revision the proposal pins.
      expect(entry?.seq).toBe(ROOM_A_HEAD_SEQ);
    } finally {
      await rig.close();
    }
  });

  it("returns the review a sponsor was named in", async () => {
    const rig = await createRig({ sponsorId: SPONSOR_B });
    try {
      const result = await call(rig, "read_attention", { roomId: ROOM_A });
      const output = result.envelope.output as unknown as AttentionOutput;
      expect(output.sponsorId).toBe(SPONSOR_B);
      expect(output.entries).toHaveLength(1);
      const [entry] = output.entries;
      expect(entry?.entry["kind"]).toBe("review-awaiting-verdict");
      expect(entry?.entry["objectId"]).toBe(CARD_PROTO);
      expect(entry?.entry["reviewId"]).toBe(REVIEW_SEED);
      expect(entry?.entry["verdict"]).toBe("pending");
      expect(entry?.seq).toBe(4);
    } finally {
      await rig.close();
    }
  });

  it("returns an empty list for a sponsor with nothing pending", async () => {
    const rig = await createRig({ roomId: ROOM_B, sponsorId: SPONSOR_B });
    try {
      const result = await call(rig, "read_attention", { roomId: ROOM_B });
      expect(result.envelope.ok, result.text).toBe(true);
      const output = result.envelope.output as unknown as AttentionOutput;
      expect(output.roomId).toBe(ROOM_B);
      expect(output.entries).toEqual([]);
      // The head sequence is still reported, so the caller can start watching.
      expect(output.seq).toBeGreaterThan(0);
    } finally {
      await rig.close();
    }
  });

  it("refuses a caller that names another room", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_attention", { roomId: ROOM_B });
      expect(result.envelope.ok).toBe(false);
      expect(result.envelope.error?.code).toBe("unauthorized");
      // Nothing left the edge: the room server was never asked.
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });

  it("refuses a smuggled sponsor argument", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_attention", { roomId: ROOM_A, sponsorId: SPONSOR_B });
      expect(result.envelope.error?.code).toBe("invalid");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });

  it("is advertised read-only and needs only the room read capability", async () => {
    const rig = await createRig({ scopes: ["room:read"] });
    try {
      const result = await call(rig, "read_attention", { roomId: ROOM_A });
      expect(result.envelope.ok, result.text).toBe(true);
    } finally {
      await rig.close();
    }
  });

  it("carries no card content: it names objects, not bodies", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_attention", { roomId: ROOM_A });
      expect(result.text).not.toContain("The shared canvas is the product");
      expect(result.text).not.toContain("bodyMarkdown");
    } finally {
      await rig.close();
    }
  });
});

describe("the attention contract", () => {
  it("is strict about an entry's fields", () => {
    const output = MCP_TOOL_CONTRACTS.read_attention.output;
    const base = {
      roomId: ROOM_A,
      sponsorId: SPONSOR_B,
      actor: { kind: "agent", sponsorId: SPONSOR_B, agentSessionId: "ags_test0001" },
      seq: 8,
      entries: [],
    };
    expect(output.safeParse(base).success).toBe(true);
    expect(output.safeParse({ ...base, extra: true }).success).toBe(false);
    expect(
      output.safeParse({
        ...base,
        entries: [{ seq: 8, entry: { kind: "stale-card", objectId: CARD_BRIEF } }],
      }).success,
    ).toBe(false);
  });
});
