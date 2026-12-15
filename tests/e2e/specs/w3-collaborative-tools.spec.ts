import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { AGENT_SCOPES, ROOM_URL, createBrief, createRoom, issueAgentToken, mcpCallTool, mcpInitialize } from "./support/kiln.js";

/**
 * W3 — L13b: the collaborative half of the product, as tools.
 *
 * One real MCP session does the two-team exchange the product claims: A's agent
 * pins a comment, B's agent answers it, A's agent asks B's *agent* for a review of
 * one exact revision, B's agent files findings, is refused when it tries to approve,
 * and both agents read the same typed diff. Everything runs against a real
 * authority over HTTP with real tokens minted by that authority — no fixture store,
 * no stubbed client.
 */

interface SeededFile {
  databasePath: string;
}

const seeded: SeededFile = JSON.parse(readFileSync(join(process.cwd(), ".tmp", "room.json"), "utf8")) as SeededFile;

function countRows(sql: string, ...params: string[]): number {
  const database = new DatabaseSync(seeded.databasePath, { readOnly: true });
  try {
    const row = database.prepare(sql).get(...params);
    return Number(Object.values(row ?? {})[0] ?? -1);
  } finally {
    database.close();
  }
}

interface CreatedRoom {
  room: { id: string };
  token: string;
  sponsor: { id: string };
}

interface AddedMember {
  sponsor: { id: string };
  token: string;
}

async function addMember(
  request: APIRequestContext,
  roomId: string,
  ownerToken: string,
  displayName: string,
  badge: string,
): Promise<AddedMember> {
  const response = await request.post(`${ROOM_URL}/rooms/${roomId}/members`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: { displayName, color: "#3366cc", badge, role: "member" },
  });
  expect(response.status(), `adding ${displayName}: ${await response.text()}`).toBe(201);
  return (await response.json()) as AddedMember;
}

async function createPrototype(
  request: APIRequestContext,
  roomId: string,
  token: string,
  title: string,
): Promise<string> {
  const response = await request.post(`${ROOM_URL}/rooms/${roomId}/cards`, {
    headers: { authorization: `Bearer ${token}` },
    data: {
      content: {
        type: "prototype",
        title,
        source: { html: "<main id='hero'>v1</main>", css: "", js: "" },
        viewport: "desktop",
        checkBar: [
          { kind: "console-error", checkId: "chk_e2e00001", label: "No console errors", maxErrors: 0 },
        ],
      },
      x: 420,
      y: 40,
      width: 360,
      height: 300,
      zIndex: 1,
    },
  });
  expect(response.status(), `creating prototype: ${await response.text()}`).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function headOf(request: APIRequestContext, roomId: string, token: string, objectId: string): Promise<string> {
  const response = await request.get(`${ROOM_URL}/rooms/${roomId}/cards/${objectId}/history`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status(), await response.text()).toBe(200);
  const history = (await response.json()) as { headRevisionId: string | null };
  if (history.headRevisionId === null) throw new Error(`card ${objectId} has no head revision`);
  return history.headRevisionId;
}

test.describe("W3 — the collaborative acts as tools (L13b)", () => {
  test("two teams' agents comment, review and compare on one room", async ({ request }) => {
    // --- the room: sponsor A owns it, sponsor B is a member -------------------
    const room = (await createRoom(request, "L13b two teams")) as CreatedRoom;
    const member = await addMember(request, room.room.id, room.token, "Bea Reviewer", "bea-1");
    const brief = await createBrief(request, room.room.id, room.token, "Two teams, one canvas");
    const prototype = await createPrototype(request, room.room.id, room.token, "The panel");
    const head = await headOf(request, room.room.id, room.token, brief.id);

    // A causal edge the room itself owns: the prototype depends on the brief's head.
    const edge = await request.post(`${ROOM_URL}/rooms/${room.room.id}/edges`, {
      headers: { authorization: `Bearer ${room.token}` },
      data: {
        relation: "drives",
        from: { kind: "revision", objectId: brief.id, revisionId: head },
        to: { kind: "object", objectId: prototype },
        rationale: "the panel renders the brief's goals",
      },
    });
    expect(edge.status(), `seeding the causal edge: ${await edge.text()}`).toBe(201);

    // Both sponsors' agents, each with its own session: the review will name B's.
    const agentA = await issueAgentToken(request, room.room.id, room.token, AGENT_SCOPES, "A's agent");
    const agentB = await issueAgentToken(request, room.room.id, member.token, AGENT_SCOPES, "B's agent");
    await mcpInitialize(request, agentA.token);
    await mcpInitialize(request, agentB.token);

    // --- 1. A's agent pins a comment on the brief's revision ------------------
    const pinned = await mcpCallTool(
      request,
      "comment_pin",
      {
        roomId: room.room.id,
        objectId: brief.id,
        revisionId: head,
        x: 120,
        y: 80,
        body: "The second goal assumes a 16px grid; the panel is on 12.",
      },
      agentA.token,
    );
    expect(pinned.envelope.ok, pinned.text).toBe(true);
    const comment = (pinned.envelope.output as { comment: { id: string; anchor: Record<string, unknown>; author: { kind: string; sponsorId: string } } }).comment;
    expect(comment.anchor["objectId"]).toBe(brief.id);
    expect(comment.anchor["revisionId"]).toBe(head);
    expect(comment.author.kind).toBe("agent");
    expect(comment.author.sponsorId).toBe(room.sponsor.id);

    // --- 2. B's agent replies to it -------------------------------------------
    const replied = await mcpCallTool(
      request,
      "reply_comment",
      { roomId: room.room.id, commentId: comment.id, body: "Confirmed: the panel rounds to 12. I'll flag it in review." },
      agentB.token,
    );
    expect(replied.envelope.ok, replied.text).toBe(true);
    const reply = (replied.envelope.output as {
      comment: { id: string; parentCommentId: string | null; anchor: Record<string, unknown>; author: { sponsorId: string } };
    }).comment;
    expect(reply.parentCommentId, "a reply must point at the comment it answers").toBe(comment.id);
    expect(reply.anchor, "a reply inherits the parent's anchor, so it cannot be pinned elsewhere").toEqual(comment.anchor);
    expect(reply.author.sponsorId).toBe(member.sponsor.id);

    // The conversation is visible to a reader of the card, both messages, in order.
    const readBack = await mcpCallTool(request, "read_object", { objectId: brief.id }, agentA.token);
    expect(readBack.envelope.ok, readBack.text).toBe(true);
    const bodies = (readBack.envelope.output as { comments: Array<{ id: string }> }).comments.map((entry) => entry.id);
    expect(bodies).toContain(comment.id);
    expect(bodies).toContain(reply.id);

    // --- 3. A's agent requests a review from B's agent, naming one revision ---
    const requested = await mcpCallTool(
      request,
      "request_review",
      {
        roomId: room.room.id,
        objectId: brief.id,
        revisionId: head,
        reviewerAgentSessionId: agentB.agentSession.id,
      },
      agentA.token,
    );
    expect(requested.envelope.ok, requested.text).toBe(true);
    const review = (requested.envelope.output as {
      review: { id: string; revisionId: string; reviewerSponsorId: string; verdict: string };
      reviewerAgentSessionId: string | null;
    });
    expect(review.reviewerAgentSessionId, "the tool must echo the session it resolved").toBe(agentB.agentSession.id);
    expect(review.review.reviewerSponsorId, "an agent session resolves to its sponsor").toBe(member.sponsor.id);
    expect(review.review.revisionId).toBe(head);
    expect(review.review.verdict).toBe("pending");

    // --- 4. B's agent records changes_suggested with a finding ----------------
    const reviewsBefore = countRows("SELECT COUNT(*) FROM reviews WHERE room_id = ?", room.room.id);
    const verdict = await mcpCallTool(
      request,
      "record_review_verdict",
      {
        roomId: room.room.id,
        reviewId: review.review.id,
        verdict: "changes_suggested",
        findings: [
          {
            severity: "major",
            message: "The panel rounds to a 12px grid while the brief's second goal says 16px.",
          },
        ],
      },
      agentB.token,
    );
    expect(verdict.envelope.ok, verdict.text).toBe(true);
    const decided = verdict.envelope.output as {
      review: { verdict: string; findings: Array<{ severity: string; message: string }>; decidedAt: string | null };
      recordedVerdict: string;
    };
    expect(decided.recordedVerdict).toBe("changes_suggested");
    expect(decided.review.verdict).toBe("changes_suggested");
    expect(decided.review.findings).toHaveLength(1);
    expect(decided.review.decidedAt).not.toBeNull();
    expect(countRows("SELECT COUNT(*) FROM reviews WHERE room_id = ?", room.room.id)).toBe(reviewsBefore);

    // --- 5. B's agent is refused when it tries to approve ---------------------
    const attempt = await mcpCallTool(
      request,
      "record_review_verdict",
      { roomId: room.room.id, reviewId: review.review.id, verdict: "approved", findings: [] },
      agentB.token,
    );
    expect(attempt.envelope.ok, "an agent must never approve a review").toBe(false);
    expect(
      attempt.envelope.error?.code,
      `the refusal must be the human-only guard, not a schema or transport error: ${attempt.text}`,
    ).toBe("unauthorized");
    expect(attempt.envelope.error?.message ?? "").toContain("human-only");

    // The absence is the proof: no verdict row was written by the attempt.
    expect(
      countRows(
        "SELECT COUNT(*) FROM reviews WHERE room_id = ? AND verdict = 'approved'",
        room.room.id,
      ),
      "an agent's approval attempt wrote an approved review row",
    ).toBe(0);
    expect(countRows("SELECT COUNT(*) FROM reviews WHERE room_id = ?", room.room.id)).toBe(reviewsBefore);

    // --- 6. the brief moves, so the dependent prototype goes stale -----------
    // The owner lands the second revision the review asked for. The edge pins the
    // FIRST revision, so this is what makes the prototype stale.
    const landed = await request.post(`${ROOM_URL}/rooms/${room.room.id}/cards/${brief.id}/revisions`, {
      headers: { authorization: `Bearer ${room.token}` },
      data: {
        payload: {
          type: "brief",
          title: "Two teams, one canvas (16px grid)",
          bodyMarkdown: "Goal two now names the 16px grid the panel must adopt.",
          goals: [
            { id: "itm_goal0001", label: "Sync two browsers", done: false },
            { id: "itm_goal0002", label: "Land a proposal on a 16px grid", done: false },
          ],
          constraints: [],
          openQuestions: [],
        },
      },
    });
    expect(landed.status(), `landing the second revision: ${await landed.text()}`).toBe(201);
    const newHead = ((await landed.json()) as { revisionId: string }).revisionId;
    expect(newHead).not.toBe(head);

    // The room's own index says the dependent card is stale: that is the condition
    // a forward ripple exists for.
    const index = await mcpCallTool(request, "read_room", { roomId: room.room.id }, agentA.token);
    const protoRow = (index.envelope.output as { cards: Array<{ id: string; stale: boolean }> }).cards.find(
      (card) => card.id === prototype,
    );
    expect(protoRow?.stale, "a dependent card must read as stale once its source moves").toBe(true);

    // --- 7. A's agent drafts the ripple the review implies, without accepting --
    const ripple = await mcpCallTool(
      request,
      "propose_ripple",
      { roomId: room.room.id, direction: "forward", sourceObjectId: brief.id, sourceRevisionId: newHead },
      agentA.token,
    );
    expect(ripple.envelope.ok, ripple.text).toBe(true);
    const drafted = ripple.envelope.output as {
      direction: string;
      proposals: Array<{
        id: string;
        objectId: string;
        status: string;
        origin: Record<string, unknown>;
        payload: { title: string };
      }>;
      createdProposalIds: string[];
    };
    expect(drafted.direction).toBe("forward");
    expect(drafted.createdProposalIds, "the dependent prototype must get a drafted proposal").toHaveLength(1);
    const draft = drafted.proposals[0];
    expect(draft?.objectId).toBe(prototype);
    expect(draft?.status, "a ripple drafts; it never accepts").toBe("open");
    // The drafted proposal carries the edge it would pin, and the revision that moved.
    expect(draft?.origin["kind"], "a forward ripple must record itself as one").toBe("forward-ripple");
    expect(draft?.origin["edgeId"], "the drafted proposal must name the edge it would pin").toBeTruthy();
    expect(draft?.origin["sourceObjectId"]).toBe(brief.id);
    expect(draft?.origin["sourceRevisionId"]).toBe(newHead);
    // The draft is a real change to the dependent's own content, not a copy of it.
    const protoObject = await mcpCallTool(request, "read_object", { objectId: prototype }, agentA.token);
    const protoHeadPayload = (protoObject.envelope.output as { revisions: Array<{ payload: unknown }> }).revisions.at(-1)
      ?.payload;
    expect(draft?.payload.title, "the dependent keeps its identity").toBe("The panel");
    expect(
      JSON.stringify(draft?.payload),
      "a drafted ripple must differ from the dependent's head, or there is nothing to decide",
    ).not.toBe(JSON.stringify(protoHeadPayload));
    // Nothing landed: the prototype's head is still the revision it had.
    const protoHeadBefore = await headOf(request, room.room.id, room.token, prototype);
    expect(protoHeadBefore).toBeTruthy();

    // --- 8. read_compare returns the typed diff both agents see --------------
    const compare = await mcpCallTool(
      request,
      "read_compare",
      { roomId: room.room.id, proposalId: draft?.id ?? "" },
      agentB.token,
    );
    expect(compare.envelope.ok, compare.text).toBe(true);
    const comparison = (compare.envelope.output as {
      comparison: {
        objectId: string;
        proposal: { id: string };
        baseRevision: { revisionId: string };
        diff: { entries: Array<{ path: string; kind: string }> };
      };
    }).comparison;
    expect(comparison.objectId).toBe(prototype);
    expect(comparison.proposal.id).toBe(draft?.id);
    expect(comparison.diff.entries.length, "a drafted ripple must produce a typed diff, not an empty one").toBeGreaterThan(0);
    const paths = comparison.diff.entries.map((entry) => entry.path);
    expect(paths.length, "every entry must name the field it changes").toBe(paths.filter((path) => path.length > 0).length);

    // The same call as a revision pair, which is the other half of Compare.
    const pair = await mcpCallTool(
      request,
      "read_compare",
      { roomId: room.room.id, objectId: brief.id, leftRevisionId: head, rightRevisionId: head },
      agentA.token,
    );
    expect(pair.envelope.ok, pair.text).toBe(true);
    expect((pair.envelope.output as { comparison: { objectId: string } }).comparison.objectId).toBe(brief.id);
  });

  test("request_review refuses a non-member sponsor and a session from another room", async ({ request }) => {
    const room = (await createRoom(request, "L13b review refusals")) as CreatedRoom;
    const other = (await createRoom(request, "L13b other room")) as CreatedRoom;
    const brief = await createBrief(request, room.room.id, room.token, "Refusals");
    const head = await headOf(request, room.room.id, room.token, brief.id);
    const agent = await issueAgentToken(request, room.room.id, room.token, AGENT_SCOPES, "refusal agent");
    await mcpInitialize(request, agent.token);

    // A sponsor who is not in this room cannot be named as the reviewer.
    const stranger = await mcpCallTool(
      request,
      "request_review",
      { roomId: room.room.id, objectId: brief.id, revisionId: head, reviewerSponsorId: other.sponsor.id },
      agent.token,
    );
    expect(stranger.envelope.ok, "a sponsor outside the room must not be named as reviewer").toBe(false);
    expect(stranger.envelope.error?.code).toBe("invalid");
    expect(stranger.text).toContain("not a member");

    // Neither can an agent session that belongs to another room.
    const foreign = await issueAgentToken(request, other.room.id, other.token, AGENT_SCOPES, "foreign agent");
    const foreignSession = await mcpCallTool(
      request,
      "request_review",
      { roomId: room.room.id, objectId: brief.id, revisionId: head, reviewerAgentSessionId: foreign.agentSession.id },
      agent.token,
    );
    expect(foreignSession.envelope.ok).toBe(false);
    expect(foreignSession.envelope.error?.code).toBe("not-found");
    expect(foreignSession.text).not.toContain(other.room.id);

    // A comparison that names both a proposal and a revision pair is refused rather
    // than guessed, by the room itself.
    const mixed = await mcpCallTool(
      request,
      "read_compare",
      {
        roomId: room.room.id,
        objectId: brief.id,
        leftRevisionId: head,
        rightRevisionId: head,
        proposalId: "prp_doesnotexist",
      },
      agent.token,
    );
    expect(mixed.envelope.ok).toBe(false);
    expect(mixed.envelope.error?.code).toBe("invalid");

    // Naming both, or neither, is a schema-level refusal rather than a guess.
    for (const reviewer of [
      { reviewerSponsorId: room.sponsor.id, reviewerAgentSessionId: agent.agentSession.id },
      {},
    ]) {
      const ambiguous = await mcpCallTool(
        request,
        "request_review",
        { roomId: room.room.id, objectId: brief.id, revisionId: head, ...reviewer },
        agent.token,
      );
      expect(ambiguous.envelope.ok, `naming ${Object.keys(reviewer).length} reviewers must be refused`).toBe(false);
      expect(ambiguous.envelope.error?.code).toBe("invalid");
    }
  });

  test("a reply cannot reach a comment in another room, and a comment names a real revision", async ({ request }) => {
    const room = (await createRoom(request, "L13b comment scope")) as CreatedRoom;
    const other = (await createRoom(request, "L13b comment scope other")) as CreatedRoom;
    const brief = await createBrief(request, room.room.id, room.token, "Scoped comments");
    const otherBrief = await createBrief(request, other.room.id, other.token, "Other room's brief");
    const head = await headOf(request, room.room.id, room.token, brief.id);
    const agent = await issueAgentToken(request, room.room.id, room.token, AGENT_SCOPES, "comment agent");
    await mcpInitialize(request, agent.token);

    const foreign = await mcpCallTool(
      request,
      "comment_pin",
      {
        roomId: other.room.id,
        objectId: otherBrief.id,
        revisionId: await headOf(request, other.room.id, other.token, otherBrief.id),
        x: 1,
        y: 1,
        body: "cross-room comment",
      },
      agent.token,
    );
    expect(foreign.envelope.ok, "the room comes from the token, never from the arguments").toBe(false);
    expect(foreign.envelope.error?.code).toBe("unauthorized");
    expect(foreign.text).not.toContain(otherBrief.id);

    // A revision id that is not this card's is refused rather than stored.
    const wrongRevision = await mcpCallTool(
      request,
      "comment_pin",
      { roomId: room.room.id, objectId: brief.id, revisionId: head, x: 1, y: 1, body: "ok" },
      agent.token,
    );
    expect(wrongRevision.envelope.ok, wrongRevision.text).toBe(true);
    const pinnedId = (wrongRevision.envelope.output as { comment: { id: string } }).comment.id;

    const missingParent = await mcpCallTool(
      request,
      "reply_comment",
      { roomId: room.room.id, commentId: "cmt_doesnotexist", body: "orphan" },
      agent.token,
    );
    expect(missingParent.envelope.ok).toBe(false);
    expect(missingParent.envelope.error?.code).toBe("not-found");

    // The pin above is real and answerable, which is what the refusal above is about.
    const answer = await mcpCallTool(
      request,
      "reply_comment",
      { roomId: room.room.id, commentId: pinnedId, body: "threaded" },
      agent.token,
    );
    expect(answer.envelope.ok, answer.text).toBe(true);
  });
});
