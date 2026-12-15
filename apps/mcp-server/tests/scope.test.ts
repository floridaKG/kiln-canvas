import { describe, expect, it } from "vitest";
import { checkCapability, AgentActor, ScopedToken, SponsorId, RoomId } from "@kiln/protocol";
import { ALL_SCOPES, call, createRig } from "./harness.js";
import { CARD_BRIEF, CARD_SECRET_B, ROOM_A, ROOM_B, SPONSOR_A, SPONSOR_B } from "../src/testing/fixture-room-server.js";

const NOW = "2026-12-15T10:00:00.000Z";

describe("cross-room refusal", () => {
  it("refuses a tool call naming another room, without touching that room", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_B });
      expect(result.isError).toBe(true);
      expect(result.envelope.error?.code).toBe("unauthorized");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });

  it("cannot read another room's card by id", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_object", { objectId: CARD_SECRET_B });
      expect(result.envelope.error?.code).toBe("not-found");
      // Every request went to the token's room; the other room was never addressed.
      expect(rig.roomServer.requests.every((request) => request.roomId === ROOM_A)).toBe(true);
      expect(result.text).not.toContain("Only Bob may read this.");
    } finally {
      await rig.close();
    }
  });

  it("refuses a token bound to another room", async () => {
    const rig = await createRig({ roomId: ROOM_B, sponsorId: SPONSOR_B });
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A });
      expect(result.envelope.error?.code).toBe("unauthorized");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });
});

describe("scope comes from the token, never from arguments", () => {
  it("refuses a read without room:read and names the missing scope", async () => {
    const rig = await createRig({ scopes: ["object:read"] });
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A });
      expect(result.isError).toBe(true);
      expect(result.envelope.error?.code).toBe("out-of-scope");
      expect(result.envelope.error?.requiredScope).toBe("room:read");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });

  it("refuses a write without object:write", async () => {
    const rig = await createRig({ scopes: ["room:read", "object:read"] });
    try {
      const result = await call(rig, "place_card_beside", {
        roomId: ROOM_A,
        besideObjectId: CARD_BRIEF,
        type: "brief",
        offset: { x: 20, y: 20 },
      });
      expect(result.envelope.error?.code).toBe("out-of-scope");
      expect(result.envelope.error?.requiredScope).toBe("object:write");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });

  it("refuses a revision proposal without revision:propose", async () => {
    const rig = await createRig({ scopes: ["room:read", "object:read", "object:write"] });
    try {
      const result = await call(rig, "propose_revision", {
        objectId: CARD_BRIEF,
        baseRevisionId: "rev_brief2",
        payload: { type: "brief", title: "T", bodyMarkdown: "", goals: [], constraints: [], openQuestions: [] },
      });
      expect(result.envelope.error?.code).toBe("out-of-scope");
      expect(result.envelope.error?.requiredScope).toBe("revision:propose");
    } finally {
      await rig.close();
    }
  });

  it("ignores a scope-shaped argument", async () => {
    const rig = await createRig({ scopes: ["object:read"] });
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A, scopes: [...ALL_SCOPES] });
      expect(result.envelope.error?.code).toBe("invalid");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });

  it("refuses a smuggled sponsorId argument", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A, sponsorId: SPONSOR_B });
      expect(result.envelope.error?.code).toBe("invalid");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });
});

describe("token lifetime", () => {
  it("stops working mid-session once the token expires", async () => {
    const rig = await createRig({ ttlSeconds: 60 });
    try {
      const first = await call(rig, "read_room", { roomId: ROOM_A });
      expect(first.envelope.ok).toBe(true);
      rig.advance(61_000);
      const second = await call(rig, "read_room", { roomId: ROOM_A });
      expect(second.isError).toBe(true);
      expect(second.envelope.error?.code).toBe("unauthorized");
    } finally {
      await rig.close();
    }
  });

  it("refuses a session with no token at all", async () => {
    const rig = await createRig({ rawToken: "" });
    try {
      const result = await call(rig, "read_room", { roomId: ROOM_A });
      expect(result.envelope.error?.code).toBe("unauthorized");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });
});

describe("human-only promotion", () => {
  it("refuses an agent asking for a promotion capability", () => {
    const actor = AgentActor.parse({ kind: "agent", sponsorId: SPONSOR_A, agentSessionId: "ags_test0001" });
    const token = ScopedToken.parse({
      tokenId: "tok_test0001",
      sponsorId: SponsorId.parse(SPONSOR_A),
      roomId: RoomId.parse(ROOM_A),
      scopes: ["room:read"],
      issuedAt: NOW,
      expiresAt: "2026-12-15T11:00:00.000Z",
    });
    for (const action of ["revision.approve", "revision.decline", "revision.restore", "merge.approve"] as const) {
      const decision = checkCapability({
        actor,
        token,
        action,
        target: { roomId: RoomId.parse(ROOM_A), ownerSponsorId: SponsorId.parse(SPONSOR_A) },
        now: NOW,
      });
      expect(decision).toMatchObject({ allowed: false, reason: "human-only-action" });
    }
  });
});
