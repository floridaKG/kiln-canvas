import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { ROOM_URL, issueAgentToken } from "./support/kiln.js";

/**
 * W2 — review requests.
 *
 * A review is pinned to one exact revision and answered by exactly one named
 * reviewer. A verdict is an opinion, never a promotion: promotion is a
 * `Decision`, and a verdict must not be able to satisfy a review of a revision
 * that has since been superseded.
 *
 * Runs against the same real stack as the W1 gate: `apps/server` (REST +
 * WebSocket + SQLite, MCP mounted at /mcp) seeded by `support/seed-room.ts`, and
 * the canvas on the real socket. No stubs.
 */

interface SeededRoomFile {
  roomId: string;
  token: string;
  briefId: string;
}

const seeded: SeededRoomFile = JSON.parse(
  readFileSync(join(process.cwd(), ".tmp", "room.json"), "utf8"),
) as SeededRoomFile;

interface Provisioned {
  cardId: string;
  revisionId: string;
  reviewId: string;
  reviewer: { sponsorId: string; token: string };
  bystander: { sponsorId: string; token: string };
}

async function addMember(
  request: APIRequestContext,
  displayName: string,
  badge: string,
): Promise<{ sponsorId: string; token: string }> {
  const response = await request.post(`${ROOM_URL}/rooms/${seeded.roomId}/members`, {
    headers: { authorization: `Bearer ${seeded.token}` },
    data: { displayName, color: "#b4522d", badge, role: "member" },
  });
  expect(response.status(), await response.text()).toBe(201);
  const body = (await response.json()) as { sponsor: { id: string }; token: string };
  return { sponsorId: body.sponsor.id, token: body.token };
}

/** A fresh tasks card, its head revision, and a review of that revision. */
async function provision(request: APIRequestContext, label: string): Promise<Provisioned> {
  const cardResponse = await request.post(`${ROOM_URL}/rooms/${seeded.roomId}/cards`, {
    headers: { authorization: `Bearer ${seeded.token}` },
    data: {
      content: {
        type: "tasks",
        title: `${label} tasks`,
        rows: [
          {
            id: "itm_task0001",
            title: "Two-browser sync",
            owner: null,
            status: "todo",
            acceptanceCriteria: [],
          },
        ],
      },
      x: 600,
      y: 40,
      width: 320,
      height: 240,
      zIndex: 3,
    },
  });
  expect(cardResponse.status(), await cardResponse.text()).toBe(201);
  const card = (await cardResponse.json()) as { id: string };

  const reviewer = await addMember(request, `${label} reviewer`, `${label}-rev`);
  const bystander = await addMember(request, `${label} bystander`, `${label}-by`);

  const snapshot = await request.get(`${ROOM_URL}/rooms/${seeded.roomId}/history`, {
    headers: { authorization: `Bearer ${seeded.token}` },
  });
  expect(snapshot.status()).toBe(200);
  const body = (await snapshot.json()) as {
    revisions: Array<{ revisionId: string; objectId: string; seq: number }>;
  };
  const head = body.revisions
    .filter((revision) => revision.objectId === card.id)
    .sort((left, right) => right.seq - left.seq)[0];
  expect(head, "the new card must have a head revision").toBeTruthy();

  const reviewResponse = await request.post(`${ROOM_URL}/rooms/${seeded.roomId}/reviews`, {
    headers: { authorization: `Bearer ${seeded.token}` },
    data: { objectId: card.id, revisionId: head?.revisionId, reviewerSponsorId: reviewer.sponsorId },
  });
  expect(reviewResponse.status(), await reviewResponse.text()).toBe(201);
  const review = (await reviewResponse.json()) as { id: string };

  return {
    cardId: card.id,
    revisionId: head?.revisionId ?? "",
    reviewId: review.id,
    reviewer,
    bystander,
  };
}

/**
 * Reviews are part of the room history (`GET /rooms/:id/history`), not of the
 * live `RoomSnapshot` on the socket — the socket carries the review.request /
 * review verdict traffic, the history is the durable record.
 */
async function readReview(request: APIRequestContext, reviewId: string) {
  const snapshot = await request.get(`${ROOM_URL}/rooms/${seeded.roomId}/history`, {
    headers: { authorization: `Bearer ${seeded.token}` },
  });
  expect(snapshot.status()).toBe(200);
  const body = (await snapshot.json()) as {
    reviews: Array<{
      id: string;
      objectId: string;
      revisionId: string;
      verdict: string;
      findings: Array<{ severity: string; message: string }>;
      decidedAt: string | null;
      requestedBy: { kind: string };
      reviewerSponsorId: string;
    }>;
  };
  const review = body.reviews.find((entry) => entry.id === reviewId);
  expect(review, `review ${reviewId} must be on the snapshot`).toBeTruthy();
  return review!;
}

test.describe("W2 — review requests", () => {
  test("a human requests review pinned to one exact revision", async ({ request }) => {
    const provisioned = await provision(request, "pin");
    const review = await readReview(request, provisioned.reviewId);

    expect(review.objectId).toBe(provisioned.cardId);
    expect(review.revisionId).toBe(provisioned.revisionId);
    expect(review.verdict).toBe("pending");
    expect(review.decidedAt).toBeNull();
    expect(review.requestedBy.kind).toBe("human");
    expect(review.reviewerSponsorId).toBe(provisioned.reviewer.sponsorId);
    expect(review.findings).toEqual([]);
  });

  test("the requested reviewer records changes_suggested with findings", async ({ request }) => {
    const provisioned = await provision(request, "verdict");
    const response = await request.patch(`${ROOM_URL}/rooms/${seeded.roomId}/reviews/${provisioned.reviewId}`, {
      headers: { authorization: `Bearer ${provisioned.reviewer.token}` },
      data: {
        verdict: "changes_suggested",
        findings: [
          { severity: "blocking", message: "tasks have no acceptance criteria", selector: "[data-id]" },
          { severity: "nit", message: "title reads like a placeholder" },
        ],
      },
    });
    expect(response.status(), await response.text()).toBe(200);

    const review = await readReview(request, provisioned.reviewId);
    expect(review.verdict).toBe("changes_suggested");
    expect(review.decidedAt).not.toBeNull();
    expect(review.findings).toHaveLength(2);
    expect(review.findings[0]).toMatchObject({ severity: "blocking", message: "tasks have no acceptance criteria" });
    // The findings are pinned to the revision that was reviewed.
    expect(review.revisionId).toBe(provisioned.revisionId);
  });

  test("a second sponsor cannot answer someone else's review", async ({ request }) => {
    const provisioned = await provision(request, "refuse");
    const response = await request.patch(`${ROOM_URL}/rooms/${seeded.roomId}/reviews/${provisioned.reviewId}`, {
      headers: { authorization: `Bearer ${provisioned.bystander.token}` },
      data: { verdict: "changes_suggested", findings: [{ severity: "major", message: "not mine to say" }] },
    });
    expect(response.status(), await response.text()).toBe(403);
    const error = (await response.json()) as { code: string; message: string };
    expect(error.code).toBe("forbidden");
    expect(error.message).toContain(provisioned.reviewer.sponsorId);

    // The refusal left the review untouched.
    const review = await readReview(request, provisioned.reviewId);
    expect(review.verdict).toBe("pending");
    expect(review.findings).toEqual([]);
  });

  test("a newer revision does not silently satisfy the old review", async ({ request }) => {
    const provisioned = await provision(request, "supersede");
    const first = await request.patch(`${ROOM_URL}/rooms/${seeded.roomId}/reviews/${provisioned.reviewId}`, {
      headers: { authorization: `Bearer ${provisioned.reviewer.token}` },
      data: { verdict: "changes_suggested", findings: [{ severity: "major", message: "tighten the copy" }] },
    });
    expect(first.status()).toBe(200);

    // The owner lands a newer revision of the same card.
    const landed = await request.post(
      `${ROOM_URL}/rooms/${seeded.roomId}/cards/${provisioned.cardId}/revisions`,
      {
        headers: { authorization: `Bearer ${seeded.token}` },
        data: {
          payload: {
            type: "tasks",
            title: "supersede tasks v2",
            rows: [
              {
                id: "itm_task0001",
                title: "Two-browser sync",
                owner: null,
                status: "done",
                acceptanceCriteria: [{ id: "itm_crit0001", label: "both tabs agree", done: true }],
              },
            ],
          },
        },
      },
    );
    expect(landed.status(), await landed.text()).toBe(201);
    const revision = (await landed.json()) as { revisionId: string };
    expect(revision.revisionId).not.toBe(provisioned.revisionId);

    // The review still points at the revision that was reviewed, with the same
    // verdict: a new revision is not an answer to an old question.
    const review = await readReview(request, provisioned.reviewId);
    expect(review.revisionId).toBe(provisioned.revisionId);
    expect(review.verdict).toBe("changes_suggested");
    expect(review.findings).toHaveLength(1);
  });

  test("an agent may file findings but cannot approve on the reviewer's behalf", async ({ request }) => {
    const provisioned = await provision(request, "agent");
    // "Connect My Agent" for the reviewer: the token acts as that sponsor.
    const agent = await issueAgentToken(
      request,
      seeded.roomId,
      provisioned.reviewer.token,
      ["room:read", "object:read", "review:request"],
      "review-agent",
    );

    // An agent may report what it found — a verdict of changes_suggested.
    const findings = await request.patch(`${ROOM_URL}/rooms/${seeded.roomId}/reviews/${provisioned.reviewId}`, {
      headers: { authorization: `Bearer ${agent.token}` },
      data: {
        verdict: "changes_suggested",
        findings: [{ severity: "major", message: "agent: rows lack owners", selector: "li" }],
      },
    });
    expect(findings.status(), await findings.text()).toBe(200);

    const review = await readReview(request, provisioned.reviewId);
    expect(review.verdict).toBe("changes_suggested");
    expect(review.findings[0]?.message).toBe("agent: rows lack owners");

    // ... but an approval must come from the human reviewer. The protocol is
    // explicit: "An agent may file findings; it may never turn them into an
    // approval." The room lane closed this in L08b (recordReviewVerdict requires a
    // human for an `approved` verdict), so this is a real assertion.
    const approval = await request.patch(`${ROOM_URL}/rooms/${seeded.roomId}/reviews/${provisioned.reviewId}`, {
      headers: { authorization: `Bearer ${agent.token}` },
      data: { verdict: "approved", findings: [] },
    });
    expect(approval.status(), await approval.text()).toBe(403);
    const refusal = (await approval.json()) as { code: string; message: string };
    expect(refusal.code).toBe("forbidden");
    expect(refusal.message).toMatch(/human/i);

    // The refusal left the review as the agent found it: findings, no promotion.
    const afterRefusal = await readReview(request, provisioned.reviewId);
    expect(afterRefusal.verdict).toBe("changes_suggested");
    expect(afterRefusal.findings[0]?.message).toBe("agent: rows lack owners");
  });
});
