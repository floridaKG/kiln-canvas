import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { AGENT_SCOPES, ROOM_URL, createBrief, createRoom, issueAgentToken } from "./support/kiln.js";

/**
 * W3 — B1: the membership role is enforced, not merely stored.
 *
 * The room derives a sponsor's scopes from their role, and an agent token may not
 * exceed its sponsor's ceiling. `apps/server/test/roles.test.ts` proves that at the
 * authority in-process; nothing in the browser-driven suite did, so a regression
 * would only have been caught by one lane's unit tests. Every case below runs
 * against a real authority over HTTP with real tokens.
 *
 * Each assertion names the defect it catches, because a bare `toBe(403)` cannot
 * tell a role refusal from a blanket lockout or a 500.
 */

interface SeededFile {
  roomId: string;
  token: string;
  databasePath: string;
}

const seeded: SeededFile = JSON.parse(readFileSync(join(process.cwd(), ".tmp", "room.json"), "utf8")) as SeededFile;

interface CreatedRoom {
  room: { id: string };
  token: string;
  sponsor: { id: string };
}

interface AddedMember {
  sponsor: { id: string };
  membership: { role: string };
  token: string;
  scopedToken: { tokenId: string; scopes: string[] };
}

/** The owner adds a member with a role; the authority mints that member's token. */
async function addMember(
  request: APIRequestContext,
  roomId: string,
  ownerToken: string,
  role: "member" | "observer",
): Promise<AddedMember> {
  const response = await request.post(`${ROOM_URL}/rooms/${roomId}/members`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: {
      displayName: role === "observer" ? "Dev Observer" : "Ana Member",
      color: role === "observer" ? "#22aa66" : "#aa2266",
      badge: role === "observer" ? "dev-1" : "ana-1",
      role,
    },
  });
  expect(response.status(), `owner must be able to add a ${role}: ${await response.text()}`).toBe(201);
  return (await response.json()) as AddedMember;
}

interface History {
  headRevisionId: string | null;
  revisions: Array<{ revisionId: string; objectId: string }>;
}

async function historyOf(request: APIRequestContext, roomId: string, token: string, objectId: string): Promise<History> {
  const response = await request.get(`${ROOM_URL}/rooms/${roomId}/cards/${objectId}/history`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as History;
}

async function cardOf(
  request: APIRequestContext,
  roomId: string,
  token: string,
  objectId: string,
): Promise<{ x: number; y: number; title: string }> {
  const response = await request.get(`${ROOM_URL}/rooms/${roomId}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status(), await response.text()).toBe(200);
  const snapshot = (await response.json()) as {
    cards: Array<{ id: string; x: number; y: number; title: string }>;
  };
  const card = snapshot.cards.find((entry) => entry.id === objectId);
  if (card === undefined) throw new Error(`card ${objectId} is missing from the room snapshot`);
  return card;
}

/** Row counts read straight from the authority's own database, as the owner sees it. */
function countRows(sql: string, ...params: string[]): number {
  const database = new DatabaseSync(seeded.databasePath, { readOnly: true });
  try {
    const row = database.prepare(sql).get(...params);
    return Number(Object.values(row ?? {})[0] ?? -1);
  } finally {
    database.close();
  }
}

test.describe("W3 — enforced roles (B1)", () => {
  test("an observer's write is refused and the accepted head does not move", async ({ request }) => {
    const room = (await createRoom(request, "B1 observer writes")) as CreatedRoom;
    const observer = await addMember(request, room.room.id, room.token, "observer");
    const brief = await createBrief(request, room.room.id, room.token, "Observer must not touch this");

    // The role, not the token, is what the room reads: an observer is minted with
    // read scopes only.
    expect(
      observer.scopedToken.scopes,
      "an observer token carrying a write scope means the role was not read when the member was added",
    ).toEqual(["room:read", "object:read"]);

    const before = await historyOf(request, room.room.id, room.token, brief.id);
    const beforeCard = await cardOf(request, room.room.id, room.token, brief.id);

    const attempts: ReadonlyArray<{
      readonly label: string;
      readonly method: "POST" | "PATCH";
      readonly path: string;
      readonly body: unknown;
    }> = [
      {
        label: "move a card (PATCH /cards/:id)",
        method: "PATCH",
        path: `${ROOM_URL}/rooms/${room.room.id}/cards/${brief.id}`,
        body: { x: 500 },
      },
      {
        label: "land a revision (POST /cards/:id/revisions)",
        method: "POST",
        path: `${ROOM_URL}/rooms/${room.room.id}/cards/${brief.id}/revisions`,
        body: { payload: { type: "brief", title: "Hijacked", bodyMarkdown: "observer wrote this", goals: [], constraints: [], openQuestions: [] } },
      },
      {
        label: "propose a revision (POST /proposals)",
        method: "POST",
        path: `${ROOM_URL}/rooms/${room.room.id}/proposals`,
        body: {
          draft: {
            objectId: brief.id,
            baseRevisionId: before.headRevisionId,
            payload: { type: "brief", title: "Hijacked", bodyMarkdown: "observer wrote this", goals: [], constraints: [], openQuestions: [] },
          },
          origin: { kind: "direct" },
        },
      },
      {
        label: "approve a revision (POST /decisions)",
        method: "POST",
        path: `${ROOM_URL}/rooms/${room.room.id}/decisions`,
        body: {
          objectId: brief.id,
          revisionId: before.headRevisionId,
          baseRevisionId: before.headRevisionId,
          kind: "approve",
          rationale: "observer trying to promote",
        },
      },
      {
        label: "pin a comment (POST /comments)",
        method: "POST",
        path: `${ROOM_URL}/rooms/${room.room.id}/comments`,
        body: {
          anchor: { objectId: brief.id, revisionId: before.headRevisionId, x: 1, y: 1 },
          body: "observer wrote this",
          parentCommentId: null,
        },
      },
    ];

    for (const attempt of attempts) {
      const response = await request.fetch(attempt.path, {
        method: attempt.method,
        headers: { authorization: `Bearer ${observer.token}`, "content-type": "application/json" },
        data: attempt.body,
      });
      expect(
        response.status(),
        `${attempt.label}: an observer must be refused 403 (not ${response.status()}); a 2xx here means the role was not consulted, a 5xx means the refusal path itself is broken`,
      ).toBe(403);
      const error = (await response.json()) as { code: string };
      expect(error.code, `${attempt.label}: the refusal must be a protocol error envelope`).toBe("forbidden");
    }

    // The status code alone would not catch a write that lands after the refusal.
    const after = await historyOf(request, room.room.id, room.token, brief.id);
    expect(
      after.headRevisionId,
      "an observer write changed the accepted head revision: the refusal happened after the mutation",
    ).toBe(before.headRevisionId);
    expect(
      after.revisions.filter((revision) => revision.objectId === brief.id).length,
      "an observer write appended a revision: the role check ran after the store was touched",
    ).toBe(before.revisions.filter((revision) => revision.objectId === brief.id).length);

    const afterCard = await cardOf(request, room.room.id, room.token, brief.id);
    expect(afterCard.x, "an observer moved a card: placement is a write and the role must gate it").toBe(beforeCard.x);
    expect(afterCard.title, "an observer changed a card's title").toBe(beforeCard.title);
  });

  test("an observer's agent cannot exceed the role, and no token or session is created", async ({ request }) => {
    const room = (await createRoom(request, "B1 observer agent")) as CreatedRoom;
    const observer = await addMember(request, room.room.id, room.token, "observer");

    const tokensBefore = countRows("SELECT COUNT(*) FROM tokens WHERE sponsor_id = ?", observer.sponsor.id);
    expect(tokensBefore, "the observer's human token is the only token their sponsor should hold").toBe(1);

    const overreaches: ReadonlyArray<readonly string[]> = [
      ["object:write"],
      ["room:read", "object:read", "revision:propose"],
      AGENT_SCOPES,
      ["room:read", "object:read", "revision:approve"],
    ];

    for (const scopes of overreaches) {
      const response = await request.post(`${ROOM_URL}/rooms/${room.room.id}/tokens`, {
        headers: { authorization: `Bearer ${observer.token}` },
        data: { agentLabel: "Dev's Agent", scopes, ttlSeconds: 3600 },
      });
      const body = await response.text();
      expect(
        response.status(),
        `scopes [${scopes.join(", ")}] on an observer: expected a named 4xx refusal, got ${response.status()} ${body}`,
      ).toBe(403);
      const error = JSON.parse(body) as { code: string; message: string };
      expect(error.code, "the over-scope refusal must be a protocol error envelope").toBe("forbidden");
      expect(
        error.message,
        `the refusal must name the role ceiling, not just say forbidden: ${error.message}`,
      ).toContain("role-scope-ceiling");
      const firstOverreach = scopes.find((scope) => scope !== "room:read" && scope !== "object:read");
      if (firstOverreach !== undefined) {
        expect(error.message, `the refusal must name the scope that exceeded the role: ${error.message}`).toContain(
          firstOverreach,
        );
      }
    }

    // The absence is the proof: a refused mint that still wrote a row would be a
    // credential nobody can see.
    expect(
      countRows("SELECT COUNT(*) FROM tokens WHERE sponsor_id = ?", observer.sponsor.id),
      "a refused agent-token mint wrote a token row for the observer's sponsor",
    ).toBe(tokensBefore);
    expect(
      countRows("SELECT COUNT(*) FROM agent_sessions WHERE sponsor_id = ?", observer.sponsor.id),
      "a refused agent-token mint created an agent session",
    ).toBe(0);

    // The read-only agent the role does allow is issued, and it still cannot write:
    // the ceiling narrows the agent, it does not forbid agents.
    const readAgent = await issueAgentToken(
      request,
      room.room.id,
      observer.token,
      ["room:read", "object:read"],
      "Dev's read-only agent",
    );
    const write = await request.post(`${ROOM_URL}/rooms/${room.room.id}/cards`, {
      headers: { authorization: `Bearer ${readAgent.token}` },
      data: {
        content: { type: "brief", title: "Agent card", bodyMarkdown: "agent wrote this", goals: [], constraints: [], openQuestions: [] },
        x: 0,
        y: 0,
        width: 320,
        height: 240,
        zIndex: 1,
      },
    });
    expect(write.status(), "an observer's read-only agent token wrote a card").toBe(403);
    expect(((await write.json()) as { code: string }).code).toBe("forbidden");
  });

  test("a member still writes and proposes, so the refusal is role-specific", async ({ request }) => {
    const room = (await createRoom(request, "B1 member works")) as CreatedRoom;
    const member = await addMember(request, room.room.id, room.token, "member");
    expect(
      member.scopedToken.scopes,
      "a member must be minted with the contributor scopes, or every write below would fail for the wrong reason",
    ).toContain("object:write");

    const brief = await createBrief(request, room.room.id, room.token, "Owner's brief");

    const own = await request.post(`${ROOM_URL}/rooms/${room.room.id}/cards`, {
      headers: { authorization: `Bearer ${member.token}` },
      data: {
        content: { type: "brief", title: "Member's own brief", bodyMarkdown: "member wrote this", goals: [], constraints: [], openQuestions: [] },
        x: 60,
        y: 60,
        width: 320,
        height: 240,
        zIndex: 2,
      },
    });
    expect(own.status(), `a member must be able to place a card: ${await own.text()}`).toBe(201);
    expect(((await own.json()) as { ownerSponsorId: string }).ownerSponsorId).toBe(member.sponsor.id);

    const head = await historyOf(request, room.room.id, room.token, brief.id);
    const proposal = await request.post(`${ROOM_URL}/rooms/${room.room.id}/proposals`, {
      headers: { authorization: `Bearer ${member.token}` },
      data: {
        draft: {
          objectId: brief.id,
          baseRevisionId: head.headRevisionId,
          payload: { type: "brief", title: "Owner's brief, member draft", bodyMarkdown: "member wrote this", goals: [], constraints: [], openQuestions: [] },
        },
        origin: { kind: "direct" },
      },
    });
    expect(proposal.status(), `a member must be able to propose on another sponsor's card: ${await proposal.text()}`).toBe(201);
    expect(((await proposal.json()) as { author: { sponsorId: string } }).author.sponsorId).toBe(member.sponsor.id);

    // And the owner's human decision still lands, so the member's proposal is real.
    const decision = await request.post(`${ROOM_URL}/rooms/${room.room.id}/decisions`, {
      headers: { authorization: `Bearer ${room.token}` },
      data: {
        objectId: brief.id,
        revisionId: head.headRevisionId,
        baseRevisionId: head.headRevisionId,
        kind: "approve",
        rationale: "owner approves the member's proposal",
      },
    });
    expect(decision.status(), `the owner must still approve: ${await decision.text()}`).toBe(201);
  });

  test("owner-only routes stay owner-only for a member", async ({ request }) => {
    const room = (await createRoom(request, "B1 owner-only")) as CreatedRoom;
    const member = await addMember(request, room.room.id, room.token, "member");
    const ownerAgent = await issueAgentToken(request, room.room.id, room.token, AGENT_SCOPES, "owner-agent");

    // The invite route is the room's growth path: a member must not be able to
    // add sponsors to a room they do not own.
    const invite = await request.post(`${ROOM_URL}/rooms/${room.room.id}/members`, {
      headers: { authorization: `Bearer ${member.token}` },
      data: { displayName: "Invited By Member", color: "#8888ff", badge: "inv-1", role: "observer" },
    });
    expect(
      invite.status(),
      `a member adding a sponsor must be refused 403, got ${invite.status()} ${await invite.text()}; a 201 means any member can grow the room`,
    ).toBe(403);
    expect(((await invite.json()) as { code: string }).code).toBe("forbidden");

    // The revoke route is not on main yet (B9). A member must not be able to remove
    // another sponsor's agent token through it, and the token must survive the
    // attempt: refused today as "no such route", refused as 403 once it lands.
    const agentSessionId = ownerAgent.agentSession.id;
    for (const attempt of [
      { method: "DELETE" as const, path: `${ROOM_URL}/rooms/${room.room.id}/agents/${agentSessionId}` },
      { method: "POST" as const, path: `${ROOM_URL}/rooms/${room.room.id}/agents/${agentSessionId}/revoke` },
    ]) {
      const response = await request.fetch(attempt.path, {
        method: attempt.method,
        headers: { authorization: `Bearer ${member.token}` },
      });
      expect(
        [403, 404].includes(response.status()),
        `${attempt.method} ${attempt.path} as a member: expected 403 (refused) or 404 (route not shipped yet), got ${response.status()}`,
      ).toBe(true);
      expect(
        response.status() === 404 || ((await response.json()) as { code: string }).code === "forbidden",
        "a member reached the agent-revoke route without being refused",
      ).toBe(true);
    }

    // The proof that nothing was revoked: the owner's agent token still authenticates.
    const stillWorks = await request.get(`${ROOM_URL}/rooms/${room.room.id}`, {
      headers: { authorization: `Bearer ${ownerAgent.token}` },
    });
    expect(
      stillWorks.status(),
      "the owner's agent token stopped working after a member called the revoke path: the attempt had an effect",
    ).toBe(200);

    // And the member's own agent is theirs to mint, so the 403 above was about
    // ownership and not about members being unable to use agents at all.
    const ownAgent = await issueAgentToken(request, room.room.id, member.token, AGENT_SCOPES, "member-agent");
    expect(ownAgent.scopedToken.scopes).toContain("object:write");
  });
});
