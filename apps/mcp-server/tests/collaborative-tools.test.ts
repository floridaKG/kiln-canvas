import { describe, expect, it } from "vitest";
import { call, createRig } from "./harness.js";
import {
  AGENT_SESSION,
  CARD_BRIEF,
  CARD_PROTO,
  CARD_TASKS,
  PROPOSAL_SEED,
  REVIEW_SEED,
  REV_BRIEF_1,
  REV_BRIEF_2,
  ROOM_A,
  ROOM_B,
  SPONSOR_A,
  SPONSOR_B,
} from "../src/testing/fixture-room-server.js";
import { MCP_TOOL_CONTRACTS, MCP_TOOL_NAMES } from "../src/protocol/contract.js";

/**
 * L13b: the collaborative half of the product as tools.
 *
 * Each case here is about the seam the edge owns: the room always comes from the
 * token, the arguments are strictly parsed, and a capability the product reserves
 * for humans is refused before the room server is asked anything. The drafting and
 * merging behaviour behind the routes is the authority's own, proven in
 * `apps/server/test`; the two-team exchange over a real authority is
 * `tests/e2e/specs/w3-collaborative-tools.spec.ts`.
 */

describe("the six collaborative tools are declared", () => {
  it("registers each name exactly once, with a strict input schema", () => {
    for (const name of [
      "comment_pin",
      "reply_comment",
      "request_review",
      "record_review_verdict",
      "read_compare",
      "propose_ripple",
    ] as const) {
      expect(MCP_TOOL_NAMES.filter((entry) => entry === name)).toHaveLength(1);
      expect(MCP_TOOL_CONTRACTS[name].input).toBeDefined();
      expect(MCP_TOOL_CONTRACTS[name].output).toBeDefined();
    }
  });

  it("still has no tool that can promote, approve or merge", () => {
    for (const name of MCP_TOOL_NAMES) {
      expect(name).not.toMatch(/approve|decline|promote|merge|restore/i);
      expect(name).not.toMatch(/(^|_)accept($|_)/);
    }
  });
});

describe("comment_pin and reply_comment", () => {
  it("pins a comment to one exact revision and echoes it", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "comment_pin", {
        roomId: ROOM_A,
        objectId: CARD_BRIEF,
        revisionId: REV_BRIEF_2,
        x: 40,
        y: 60,
        body: "The grid note belongs here.",
      });
      expect(result.envelope.ok, result.text).toBe(true);
      const comment = (result.envelope.output as { comment: Record<string, unknown> }).comment;
      expect(comment["anchor"]).toMatchObject({ objectId: CARD_BRIEF, revisionId: REV_BRIEF_2, x: 40, y: 60 });
      expect(comment["parentCommentId"]).toBeNull();
      expect((comment["author"] as { sponsorId: string }).sponsorId).toBe(SPONSOR_A);
    } finally {
      await rig.close();
    }
  });

  it("threads a reply under the parent's anchor", async () => {
    const rig = await createRig();
    try {
      const parent = await call(rig, "comment_pin", {
        roomId: ROOM_A,
        objectId: CARD_BRIEF,
        revisionId: REV_BRIEF_2,
        x: 10,
        y: 10,
        body: "Parent.",
      });
      const parentComment = (parent.envelope.output as { comment: { id: string; anchor: unknown } }).comment;

      const reply = await call(rig, "reply_comment", {
        roomId: ROOM_A,
        commentId: parentComment.id,
        body: "Reply.",
      });
      expect(reply.envelope.ok, reply.text).toBe(true);
      const comment = (reply.envelope.output as { comment: Record<string, unknown> }).comment;
      expect(comment["parentCommentId"]).toBe(parentComment.id);
      expect(comment["anchor"]).toEqual(parentComment.anchor);
    } finally {
      await rig.close();
    }
  });

  it("refuses a reply to a comment that does not exist", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "reply_comment", {
        roomId: ROOM_A,
        commentId: "cmt_missing1",
        body: "orphan",
      });
      expect(result.envelope.ok).toBe(false);
      expect(result.envelope.error?.code).toBe("not-found");
    } finally {
      await rig.close();
    }
  });

  it("takes the room from the token, not from the arguments", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "comment_pin", {
        roomId: ROOM_B,
        objectId: CARD_BRIEF,
        revisionId: REV_BRIEF_2,
        x: 1,
        y: 1,
        body: "cross-room",
      });
      expect(result.envelope.ok).toBe(false);
      expect(result.envelope.error?.code).toBe("unauthorized");
      expect(rig.roomServer.requests.length, "nothing may leave the edge for a foreign room").toBe(0);
    } finally {
      await rig.close();
    }
  });

  it("refuses an unknown argument rather than ignoring it", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "comment_pin", {
        roomId: ROOM_A,
        objectId: CARD_BRIEF,
        revisionId: REV_BRIEF_2,
        x: 1,
        y: 1,
        body: "x",
        author: { kind: "human", sponsorId: SPONSOR_B },
      });
      expect(result.envelope.error?.code).toBe("invalid");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });
});

describe("request_review names a sponsor or their agent", () => {
  it("resolves an agent session to its sponsor and echoes the session", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "request_review", {
        roomId: ROOM_A,
        objectId: CARD_BRIEF,
        revisionId: REV_BRIEF_2,
        reviewerAgentSessionId: AGENT_SESSION,
      });
      expect(result.envelope.ok, result.text).toBe(true);
      const output = result.envelope.output as {
        review: { reviewerSponsorId: string; revisionId: string };
        reviewerAgentSessionId: string | null;
      };
      expect(output.reviewerAgentSessionId).toBe(AGENT_SESSION);
      expect(output.review.reviewerSponsorId).toBe(SPONSOR_A);
      expect(output.review.revisionId).toBe(REV_BRIEF_2);
    } finally {
      await rig.close();
    }
  });

  it("still accepts a sponsor id", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "request_review", {
        roomId: ROOM_A,
        objectId: CARD_BRIEF,
        revisionId: REV_BRIEF_2,
        reviewerSponsorId: SPONSOR_B,
      });
      expect(result.envelope.ok, result.text).toBe(true);
      expect((result.envelope.output as { reviewerAgentSessionId: string | null }).reviewerAgentSessionId).toBeNull();
    } finally {
      await rig.close();
    }
  });

  it("refuses naming both reviewers or neither", async () => {
    const rig = await createRig();
    try {
      const both = await call(rig, "request_review", {
        roomId: ROOM_A,
        objectId: CARD_BRIEF,
        revisionId: REV_BRIEF_2,
        reviewerSponsorId: SPONSOR_B,
        reviewerAgentSessionId: AGENT_SESSION,
      });
      expect(both.envelope.error?.code).toBe("invalid");
      const neither = await call(rig, "request_review", {
        roomId: ROOM_A,
        objectId: CARD_BRIEF,
        revisionId: REV_BRIEF_2,
      });
      expect(neither.envelope.error?.code).toBe("invalid");
    } finally {
      await rig.close();
    }
  });

  it("refuses a sponsor who is not in the room", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "request_review", {
        roomId: ROOM_A,
        objectId: CARD_BRIEF,
        revisionId: REV_BRIEF_2,
        reviewerSponsorId: "spn_stranger1",
      });
      expect(result.envelope.ok).toBe(false);
      expect(result.envelope.error?.code).toBe("invalid");
    } finally {
      await rig.close();
    }
  });
});

describe("record_review_verdict can never approve", () => {
  it("records changes_suggested with findings", async () => {
    const rig = await createRig({ sponsorId: SPONSOR_B });
    try {
      const result = await call(rig, "record_review_verdict", {
        roomId: ROOM_A,
        reviewId: REVIEW_SEED,
        verdict: "changes_suggested",
        findings: [{ severity: "major", message: "The grid is 12px, the brief says 16." }],
      });
      expect(result.envelope.ok, result.text).toBe(true);
      const output = result.envelope.output as {
        review: { verdict: string; findings: unknown[]; decidedAt: string | null };
        recordedVerdict: string;
      };
      expect(output.recordedVerdict).toBe("changes_suggested");
      expect(output.review.verdict).toBe("changes_suggested");
      expect(output.review.findings).toHaveLength(1);
      expect(output.review.decidedAt).not.toBeNull();
    } finally {
      await rig.close();
    }
  });

  it("refuses an agent's approval at the guard, before the room server is asked", async () => {
    const rig = await createRig({ sponsorId: SPONSOR_B });
    try {
      const result = await call(rig, "record_review_verdict", {
        roomId: ROOM_A,
        reviewId: REVIEW_SEED,
        verdict: "approved",
        findings: [],
      });
      expect(result.envelope.ok, "an agent must never approve").toBe(false);
      expect(result.envelope.error?.code).toBe("unauthorized");
      expect(result.envelope.error?.message ?? "").toContain("human-only");
      expect(
        rig.roomServer.requests.length,
        "the human-only refusal must happen before any scope is read or any request is made",
      ).toBe(0);
    } finally {
      await rig.close();
    }
  });

  it("refuses looks_good for an agent too, because it is stored as an approval", async () => {
    const rig = await createRig({ sponsorId: SPONSOR_B });
    try {
      const result = await call(rig, "record_review_verdict", {
        roomId: ROOM_A,
        reviewId: REVIEW_SEED,
        verdict: "looks_good",
        findings: [],
      });
      expect(result.envelope.ok).toBe(false);
      expect(result.envelope.error?.code).toBe("unauthorized");
      expect(result.envelope.error?.message ?? "").toContain("human-only");
      expect(rig.roomServer.requests.length).toBe(0);
    } finally {
      await rig.close();
    }
  });

  // A human recording `looks_good` (stored as the approval it is) needs a human
  // token with the approve scope; the unit rig mints agent tokens, so that path is
  // covered by the authority's own REST tests and the e2e exchange.

  it("refuses a verdict on a review the caller was not asked to review", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "record_review_verdict", {
        roomId: ROOM_A,
        reviewId: REVIEW_SEED,
        verdict: "changes_suggested",
        findings: [],
      });
      expect(result.envelope.ok).toBe(false);
      // The room refuses a verdict from anyone but the reviewer it asked; the
      // client surfaces a 403 as `unauthorized` with the room's own message.
      expect(result.envelope.error?.code).toBe("unauthorized");
      expect(result.envelope.error?.message ?? "").toContain("named reviewer");
    } finally {
      await rig.close();
    }
  });
});

describe("read_compare", () => {
  it("compares a proposal against the revision it was drafted on", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_compare", { roomId: ROOM_A, proposalId: PROPOSAL_SEED });
      expect(result.envelope.ok, result.text).toBe(true);
      const comparison = (result.envelope.output as { comparison: Record<string, unknown> }).comparison;
      expect(comparison["objectId"]).toBe(CARD_BRIEF);
      expect((comparison["proposal"] as { id: string }).id).toBe(PROPOSAL_SEED);
    } finally {
      await rig.close();
    }
  });

  it("compares two revisions of one card", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "read_compare", {
        roomId: ROOM_A,
        objectId: CARD_BRIEF,
        leftRevisionId: REV_BRIEF_1,
        rightRevisionId: REV_BRIEF_2,
      });
      expect(result.envelope.ok, result.text).toBe(true);
      const comparison = (result.envelope.output as { comparison: Record<string, unknown> }).comparison;
      expect(comparison["objectId"]).toBe(CARD_BRIEF);
      expect((comparison["left"] as { revisionId: string }).revisionId).toBe(REV_BRIEF_1);
      expect((comparison["right"] as { revisionId: string }).revisionId).toBe(REV_BRIEF_2);
    } finally {
      await rig.close();
    }
  });

  it("refuses a half-specified comparison instead of guessing", async () => {
    const rig = await createRig();
    try {
      const missing = await call(rig, "read_compare", { roomId: ROOM_A, objectId: CARD_BRIEF });
      expect(missing.envelope.error?.code).toBe("invalid");
      // A proposal named together with a revision pair is the real room-client's
      // refusal, proven against it in tests/e2e/specs/w3-collaborative-tools.spec.ts.
    } finally {
      await rig.close();
    }
  });
});

describe("propose_ripple drafts and never accepts", () => {
  it("drafts a forward ripple with the edge it would pin", async () => {
    const rig = await createRig();
    try {
      const result = await call(rig, "propose_ripple", {
        roomId: ROOM_A,
        direction: "forward",
        sourceObjectId: CARD_BRIEF,
        sourceRevisionId: REV_BRIEF_2,
      });
      expect(result.envelope.ok, result.text).toBe(true);
      const output = result.envelope.output as {
        direction: string;
        proposals: Array<{ status: string; objectId: string; origin: Record<string, unknown> }>;
        createdProposalIds: string[];
      };
      expect(output.direction).toBe("forward");
      expect(output.proposals.length).toBeGreaterThan(0);
      for (const proposal of output.proposals) {
        expect(proposal.status, "a ripple drafts; it never accepts").toBe("open");
        expect(proposal.objectId).not.toBe(CARD_BRIEF);
        expect(proposal.origin["kind"]).toMatch(/ripple/);
      }
      // Every drafted proposal is named in the answer, so the caller can decide on it.
      expect(output.createdProposalIds).toHaveLength(output.proposals.length);
    } finally {
      await rig.close();
    }
  });

  it("drafts a reverse ripple from a pin comment", async () => {
    const rig = await createRig();
    try {
      const pinned = await call(rig, "comment_pin", {
        roomId: ROOM_A,
        objectId: CARD_PROTO,
        revisionId: "rev_proto1",
        x: 5,
        y: 5,
        body: "The hero overflows at 12px.",
      });
      const commentId = (pinned.envelope.output as { comment: { id: string } }).comment.id;
      const result = await call(rig, "propose_ripple", {
        roomId: ROOM_A,
        direction: "reverse",
        commentId,
      });
      expect(result.envelope.ok, result.text).toBe(true);
      const output = result.envelope.output as {
        direction: string;
        proposals: Array<{ objectId: string; origin: Record<string, unknown> }>;
      };
      expect(output.direction).toBe("reverse");
      for (const proposal of output.proposals) {
        expect([CARD_BRIEF, CARD_TASKS]).toContain(proposal.objectId);
      }
    } finally {
      await rig.close();
    }
  });

  it("refuses a direction whose arguments do not match it", async () => {
    const rig = await createRig();
    try {
      const forwardWithoutSource = await call(rig, "propose_ripple", {
        roomId: ROOM_A,
        direction: "forward",
      });
      expect(forwardWithoutSource.envelope.error?.code).toBe("invalid");

      const reverseWithSource = await call(rig, "propose_ripple", {
        roomId: ROOM_A,
        direction: "reverse",
        commentId: "cmt_any00001",
        sourceObjectId: CARD_BRIEF,
      });
      expect(reverseWithSource.envelope.error?.code).toBe("invalid");
    } finally {
      await rig.close();
    }
  });
});
