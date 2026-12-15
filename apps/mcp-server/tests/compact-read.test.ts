import { describe, expect, it } from "vitest";
import { call, createRig } from "./harness.js";
import {
  CARD_BRIEF,
  CARD_PROTO,
  CARD_TASKS,
  REV_BRIEF_2,
  ROOM_A_HEAD_SEQ,
  ROOM_A,
  ROOM_B,
  SPONSOR_B,
} from "../src/testing/fixture-room-server.js";
import { MCP_TOOL_CONTRACTS } from "../src/protocol/contract.js";

/**
 * B12: `read_room` answers with an index, not the snapshot.
 *
 * The point of the row is that an agent's context stops being flooded, so the
 * assertions are about what is *absent* from the compact answer and about the
 * `since` filter, not only about which keys are present.
 */

interface CompactOutput {
  mode: string;
  roomId: string;
  seq: number;
  cards: Array<{
    id: string;
    type: string;
    title: string;
    headRevisionId: string | null;
    stale: boolean;
    myAttentionCount: number;
    seq: number;
  }>;
  sponsors: Array<{ id: string }>;
}

describe("read_room returns the compact index by default", () => {
  it("carries one row per card with exactly the index fields", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A });
      expect(result.envelope.ok).toBe(true);

      const output = result.envelope.output as unknown as CompactOutput;
      expect(output.mode).toBe("compact");
      expect(output.roomId).toBe(ROOM_A);
      expect(output.seq).toBe(ROOM_A_HEAD_SEQ);
      expect(output.cards.map((card) => card.id).sort()).toEqual([CARD_BRIEF, CARD_PROTO, CARD_TASKS].sort());

      for (const card of output.cards) {
        expect(Object.keys(card).sort()).toEqual(
          ["headRevisionId", "id", "myAttentionCount", "seq", "stale", "title", "type"].sort(),
        );
        expect(typeof card.title).toBe("string");
        expect(typeof card.stale).toBe("boolean");
        expect(card.myAttentionCount).toBeGreaterThanOrEqual(0);
      }

      const brief = output.cards.find((card) => card.id === CARD_BRIEF);
      expect(brief?.headRevisionId).toBe(REV_BRIEF_2);
      expect(output.sponsors.length).toBeGreaterThan(0);
    } finally {
      await rig.close();
    }
  });

  it("does not carry card content, revisions or comments", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A });
      const text = result.text;
      // The seeded brief body, a prototype's source and a comment body all live
      // behind read_object; none of them may appear in the index.
      expect(text).not.toContain("The shared canvas is the product");
      expect(text).not.toContain("bodyMarkdown");
      expect(text).not.toContain("untrusted_comment");
      expect(text).not.toContain("Please keep the grid at 16px");
      expect(text).not.toContain("<main id='hero'>");
    } finally {
      await rig.close();
    }
  });

  it("counts the caller's own attention entries per card", async () => {
    const rig = await createRig({ sponsorId: SPONSOR_B });
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A });
      const output = result.envelope.output as unknown as CompactOutput;
      const proto = output.cards.find((card) => card.id === CARD_PROTO);
      // Bob is the named reviewer of the seeded review on the prototype.
      expect(proto?.myAttentionCount).toBe(1);
      const brief = output.cards.find((card) => card.id === CARD_BRIEF);
      expect(brief?.myAttentionCount).toBe(0);
    } finally {
      await rig.close();
    }
  });
});

describe("read_room since=<seq> returns only what changed", () => {
  it("filters to cards whose last change is after the sequence", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A, since: 6 });
      const output = result.envelope.output as unknown as CompactOutput;
      // The brief's second revision landed at 7 and its comment at 8; the other
      // two cards last changed at 4 and 6.
      expect(output.cards.map((card) => card.id)).toEqual([CARD_BRIEF]);
      expect(output.cards[0]?.seq).toBe(ROOM_A_HEAD_SEQ);
    } finally {
      await rig.close();
    }
  });

  it("returns nothing once the caller is at the head sequence", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A, since: ROOM_A_HEAD_SEQ });
      const output = result.envelope.output as unknown as CompactOutput;
      expect(output.cards).toEqual([]);
      expect(output.seq).toBe(ROOM_A_HEAD_SEQ);
    } finally {
      await rig.close();
    }
  });

  it("returns every card when the caller has seen nothing", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A, since: 0 });
      const output = result.envelope.output as unknown as CompactOutput;
      expect(output.cards).toHaveLength(3);
    } finally {
      await rig.close();
    }
  });

  it("refuses a negative or non-integer sequence", async () => {
    const rig = await createRig();
    try {
      const negative = await call(rig, "read_room", { roomId: ROOM_A, since: -1 });
      expect(negative.envelope.error?.code).toBe("invalid");
      const fractional = await call(rig, "read_room", { roomId: ROOM_A, since: 1.5 });
      expect(fractional.envelope.error?.code).toBe("invalid");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });
});

describe("read_room full:true still serves the snapshot", () => {
  it("returns the room, cards and stale records when asked", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A, full: true });
      expect(result.envelope.ok).toBe(true);
      const output = result.envelope.output as unknown as {
        mode: string;
        room: { id: string; name: string };
        cards: Array<{ id: string; bodyMarkdown?: string }>;
        stale: unknown[];
        seq: number;
      };
      expect(output.mode).toBe("full");
      expect(output.room.id).toBe(ROOM_A);
      expect(output.cards).toHaveLength(3);
      expect(output.stale).toEqual([]);
      expect(output.seq).toBe(ROOM_A_HEAD_SEQ);
    } finally {
      await rig.close();
    }
  });

  it("applies since to the snapshot too, so a delta read can be full", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A, full: true, since: 6 });
      const output = result.envelope.output as unknown as { cards: Array<{ id: string }> };
      expect(output.cards.map((card) => card.id)).toEqual([CARD_BRIEF]);
    } finally {
      await rig.close();
    }
  });

  it("never crosses the token's room in either mode", async () => {
    const rig = await createRig();
    try {
      for (const args of [{ roomId: ROOM_B }, { roomId: ROOM_B, full: true }, { roomId: ROOM_B, since: 0 }]) {
        const result = await call(rig, "read_room", args);
        expect(result.envelope.error?.code).toBe("unauthorized");
      }
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });
});

describe("the compact contract", () => {
  it("is strict: an unknown field in a compact row is refused", () => {
    const output = MCP_TOOL_CONTRACTS.read_room.output;
    const compact = {
      mode: "compact",
      roomId: ROOM_A,
      seq: 1,
      cards: [
        {
          id: CARD_BRIEF,
          type: "brief",
          title: "t",
          headRevisionId: null,
          stale: false,
          myAttentionCount: 0,
          seq: 1,
          bodyMarkdown: "leaked",
        },
      ],
      sponsors: [],
    };
    expect(output.safeParse(compact).success).toBe(false);
  });

  it("refuses a compact answer that omits the room sequence", () => {
    const output = MCP_TOOL_CONTRACTS.read_room.output;
    expect(
      output.safeParse({ mode: "compact", roomId: ROOM_A, cards: [], sponsors: [] }).success,
    ).toBe(false);
  });

  it("accepts the input shape it advertises and nothing more", () => {
    const input = MCP_TOOL_CONTRACTS.read_room.input;
    expect(input.safeParse({ roomId: ROOM_A }).success).toBe(true);
    expect(input.safeParse({ roomId: ROOM_A, since: 4, full: true }).success).toBe(true);
    expect(input.safeParse({ roomId: ROOM_A, since: "4" }).success).toBe(false);
    expect(input.safeParse({ roomId: ROOM_A, full: "yes" }).success).toBe(false);
  });
});
