import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { AGENT_SCOPES, ROOM_URL, createRoom, issueAgentToken, mcpCallTool, mcpInitialize } from "./support/kiln.js";

/**
 * L13e — the two-team run that closes L13.
 *
 * One room, four people, three agents, and the whole journey the product is sold
 * on: an owner invites a client stakeholder and two agency teammates by code; the
 * observer's agent is refused on write and on over-scope mint; the agency's agents
 * write the brief and place the prototype; the engineer's proposal goes stale when
 * someone else's work lands first, and it is re-based rather than re-done; the
 * agents trade a pin comment and a review verdict; promotion never leaves a human's
 * hands; and the export carries exactly the accepted work.
 *
 * Everything here runs against a real authority over HTTP with real tokens minted
 * by that authority, and the negatives are asserted against its SQLite, not against
 * the answers it chose to give.
 */

interface SeededFile {
  databasePath: string;
}

const seeded: SeededFile = JSON.parse(
  readFileSync(join(process.cwd(), ".tmp", "room.json"), "utf8"),
) as SeededFile;

function query<T extends Record<string, unknown>>(sql: string, ...params: string[]): T[] {
  const database = new DatabaseSync(seeded.databasePath, { readOnly: true });
  try {
    return database.prepare(sql).all(...params) as T[];
  } finally {
    database.close();
  }
}

function count(sql: string, ...params: string[]): number {
  const rows = query<Record<string, number>>(sql, ...params);
  return Number(Object.values(rows[0] ?? { "COUNT(*)": -1 })[0] ?? -1);
}

interface Identity {
  sponsor: { id: string; displayName: string; badge: string };
  membership: { role: string };
  token: string;
}

/** The owner mints a single-use link; the joiner redeems it and gets their own token. */
async function inviteAndJoin(
  request: APIRequestContext,
  roomId: string,
  ownerToken: string,
  role: "member" | "observer",
  displayName: string,
): Promise<Identity> {
  const invite = await request.post(`${ROOM_URL}/rooms/${roomId}/invites`, {
    headers: { authorization: `Bearer ${ownerToken}` },
    data: { role },
  });
  expect(invite.status(), `minting a ${role} invite: ${await invite.text()}`).toBe(201);
  const { code } = (await invite.json()) as { code: string };
  expect(code.length, "an invite code must be a real code").toBeGreaterThan(3);

  // Public by design: the joiner has no token, the code is what proves the invite.
  const joined = await request.post(`${ROOM_URL}/invites/${code}/join`, {
    data: { displayName },
  });
  expect(joined.status(), `joining as ${displayName}: ${await joined.text()}`).toBe(201);
  const identity = (await joined.json()) as Identity;
  expect(identity.membership.role, `${displayName} must join as ${role}`).toBe(role);
  expect(identity.sponsor.displayName).toBe(displayName);
  expect(identity.token.length, "the joiner must be given a token of their own").toBeGreaterThan(20);
  return identity;
}

/** `read_attention` frames each entry with the room sequence it arrived at. */
function attentionEntries(result: { envelope: { output?: unknown } }): Array<Record<string, unknown>> {
  const output = result.envelope.output as { entries: Array<{ entry: Record<string, unknown> }> };
  return output.entries.map((framed) => framed.entry);
}

async function headOf(
  request: APIRequestContext,
  roomId: string,
  token: string,
  objectId: string,
): Promise<string> {
  const response = await request.get(`${ROOM_URL}/rooms/${roomId}/cards/${objectId}/history`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(response.status(), await response.text()).toBe(200);
  const history = (await response.json()) as { headRevisionId: string | null };
  if (history.headRevisionId === null) throw new Error(`card ${objectId} has no head revision`);
  return history.headRevisionId;
}

/**
 * The human half of promotion: the owner lands the draft's payload as a new
 * revision — the only thing that moves a card's head — and records the approval
 * that answers the proposal. Both calls carry a human's token; an agent holds no
 * action that can make them.
 */
async function landAndAccept(
  request: APIRequestContext,
  roomId: string,
  humanToken: string,
  input: { objectId: string; baseRevisionId: string; payload: Record<string, unknown>; proposalId: string; rationale: string },
): Promise<string> {
  const landed = await request.post(`${ROOM_URL}/rooms/${roomId}/cards/${input.objectId}/revisions`, {
    headers: { authorization: `Bearer ${humanToken}` },
    data: { payload: input.payload, baseRevisionId: input.baseRevisionId },
  });
  expect(landed.status(), `landing the accepted draft: ${await landed.text()}`).toBe(201);
  const revision = (await landed.json()) as { revisionId: string };

  const decision = await request.post(`${ROOM_URL}/rooms/${roomId}/decisions`, {
    headers: { authorization: `Bearer ${humanToken}` },
    data: {
      objectId: input.objectId,
      revisionId: revision.revisionId,
      baseRevisionId: revision.revisionId,
      kind: "approve",
      rationale: input.rationale,
      proposalId: input.proposalId,
    },
  });
  expect(decision.status(), `recording the approval: ${await decision.text()}`).toBe(201);
  return revision.revisionId;
}

test.describe("L13e — two teams, one room, one journey", () => {
  test("the whole collaboration runs, and promotion never leaves a human's hands", async ({ request }) => {
    // ---------------------------------------------------------------- 1. the room
    const room = (await createRoom(request, "Onboarding revamp")) as {
      room: { id: string; name: string };
      token: string;
      sponsor: { id: string; displayName: string };
    };
    const cleo = { sponsor: room.sponsor, token: room.token };
    const ana = await inviteAndJoin(request, room.room.id, room.token, "member", "Ana Ruiz");
    const ben = await inviteAndJoin(request, room.room.id, room.token, "member", "Ben Okafor");
    const dev = await inviteAndJoin(request, room.room.id, room.token, "observer", "Dev Shah");

    // Each landed as their own sponsor with their own badge — the invite conferred
    // an identity, not a copy of the owner's.
    const badges = [cleo.sponsor.displayName, ana.sponsor.badge, ben.sponsor.badge, dev.sponsor.badge];
    expect(new Set(badges).size, `every participant needs their own identity: ${badges.join(", ")}`).toBe(4);
    expect(ana.sponsor.id).not.toBe(cleo.sponsor.id);
    expect(dev.sponsor.id).not.toBe(ana.sponsor.id);

    // ------------------------------------------------- 2. the observer is refused
    const devAgentsBefore = count(
      "SELECT COUNT(*) FROM agent_sessions WHERE room_id = ? AND sponsor_id = ?",
      room.room.id,
      dev.sponsor.id,
    );
    // An observer asking for a write scope is refused, and no agent row is created:
    // a scope the role does not have must not be mintable in the first place.
    const overScope = await request.post(`${ROOM_URL}/rooms/${room.room.id}/tokens`, {
      headers: { authorization: `Bearer ${dev.token}` },
      data: {
        agentLabel: "dev's over-reaching agent",
        scopes: ["room:read", "object:read", "object:write", "revision:propose"],
      },
    });
    // The body is deliberately not printed: a permissive build answers 201 with a
    // live token, and a token must never reach a log.
    expect(overScope.status(), "an observer must not mint write scopes").toBe(403);
    expect(
      count(
        "SELECT COUNT(*) FROM agent_sessions WHERE room_id = ? AND sponsor_id = ?",
        room.room.id,
        dev.sponsor.id,
      ),
      "a refused mint must not leave an agent row behind",
    ).toBe(devAgentsBefore);

    // Read-only is what an observer's agent gets, and read-only is what it can do.
    const devAgent = await issueAgentToken(request, room.room.id, dev.token, ["room:read", "object:read"], "dev's agent");
    await mcpInitialize(request, devAgent.token);

    // The room is empty, so the only way to write is to place the first card; that
    // is the call the observer's agent is refused.
    const devWrite = await mcpCallTool(
      request,
      "propose_revision",
      {
        objectId: "obj_whatever1",
        baseRevisionId: "rev_whatever1",
        payload: { type: "brief", title: "observer write", bodyMarkdown: "", goals: [], constraints: [], openQuestions: [] },
      },
      devAgent.token,
    );
    expect(devWrite.envelope.ok, "an observer's agent must not write").toBe(false);
    expect(devWrite.envelope.error?.code, devWrite.text).toBe("out-of-scope");
    expect(devWrite.envelope.error?.requiredScope).toBe("revision:propose");

    // ------------------------------------- 3. the brief, the prototype, the tasks
    const briefContent = {
      type: "brief" as const,
      title: "Onboarding revamp",
      bodyMarkdown: "The first five minutes decide whether a trial converts.",
      goals: [
        { id: "itm_goal0001", label: "One screen, one decision", done: false },
        { id: "itm_goal0002", label: "No dead ends on mobile", done: false },
      ],
      constraints: [],
      openQuestions: [],
    };
    // Cleo's agent writes the brief: an agent may create a card in its own
    // sponsor's name, and the card is born with revision 1.
    const cleoAgent = await issueAgentToken(request, room.room.id, cleo.token, AGENT_SCOPES, "cleo's agent");
    await mcpInitialize(request, cleoAgent.token);
    const briefCreated = await request.post(`${ROOM_URL}/rooms/${room.room.id}/cards`, {
      headers: { authorization: `Bearer ${cleoAgent.token}` },
      data: { content: briefContent, x: 40, y: 40, width: 320, height: 240, zIndex: 1 },
    });
    expect(briefCreated.status(), `cleo's agent writes the brief: ${await briefCreated.text()}`).toBe(201);
    const brief = (await briefCreated.json()) as { id: string; ownerSponsorId: string };
    expect(brief.ownerSponsorId, "the brief belongs to the sponsor whose agent wrote it").toBe(cleo.sponsor.id);
    const briefHead = await headOf(request, room.room.id, cleo.token, brief.id);

    // Ana's agent places the prototype beside it, through the tool surface.
    const anaAgent = await issueAgentToken(request, room.room.id, ana.token, AGENT_SCOPES, "ana's agent");
    await mcpInitialize(request, anaAgent.token);
    const placed = await mcpCallTool(
      request,
      "place_card_beside",
      { roomId: room.room.id, besideObjectId: brief.id, type: "prototype", offset: { x: 40, y: 0 } },
      anaAgent.token,
    );
    expect(placed.envelope.ok, placed.text).toBe(true);
    const prototype = (placed.envelope.output as { card: { id: string; ownerSponsorId: string } }).card;
    expect(prototype.ownerSponsorId, "the prototype is Ana's card").toBe(ana.sponsor.id);
    const protoHead1 = await headOf(request, room.room.id, ana.token, prototype.id);

    // The tasks card, so the export has rows to carry.
    const tasksCreated = await request.post(`${ROOM_URL}/rooms/${room.room.id}/cards`, {
      headers: { authorization: `Bearer ${cleoAgent.token}` },
      data: {
        content: {
          type: "tasks",
          title: "Onboarding tasks",
          rows: [
            { id: "itm_task0001", title: "Wire the first screen", owner: null, status: "todo", acceptanceCriteria: [] },
            { id: "itm_task0002", title: "Ship the mobile pass", owner: null, status: "todo", acceptanceCriteria: [] },
          ],
        },
        x: 40,
        y: 320,
        width: 320,
        height: 240,
        zIndex: 2,
      },
    });
    expect(tasksCreated.status(), await tasksCreated.text()).toBe(201);
    const tasks = (await tasksCreated.json()) as { id: string };

    // ------------------------------------ 4. Ben's proposal goes stale, and is re-based
    const benAgent = await issueAgentToken(request, room.room.id, ben.token, AGENT_SCOPES, "ben's agent");
    await mcpInitialize(request, benAgent.token);

    const benDraft = await mcpCallTool(
      request,
      "propose_revision",
      {
        objectId: prototype.id,
        baseRevisionId: protoHead1,
        // Ben's change is in the behaviour, not the markup: the section Cleo's
        // landing will touch is left alone, so the re-base merges instead of
        // conflicting — which is the whole point of re-basing.
        payload: {
          type: "prototype",
          title: "Prototype beside the brief",
          source: {
            html: '<main id="app"></main>',
            css: "",
            js: "document.querySelector('h1').addEventListener('click', () => history.pushState({}, '', '/start'));",
          },
          viewport: "desktop",
          checkBar: [{ kind: "console-error", checkId: "chk_onb00001", label: "No console errors", maxErrors: 0 }],
        },
      },
      benAgent.token,
    );
    expect(benDraft.envelope.ok, benDraft.text).toBe(true);
    const benProposal = (benDraft.envelope.output as { proposal: { id: string; baseRevisionId: string } }).proposal;
    expect(benProposal.baseRevisionId).toBe(protoHead1);

    // Someone else's work lands on the same card first: Cleo's agent drafts a change
    // to the source, and Ana — the card's owner, and the only human who can — lands
    // and accepts it. (Promotion is owner-only, so the accepting human is Ana, not
    // Cleo.)
    const cleoDraft = await mcpCallTool(
      request,
      "propose_revision",
      {
        objectId: prototype.id,
        baseRevisionId: protoHead1,
        payload: {
          type: "prototype",
          title: "Prototype beside the brief",
          source: { html: "<main id='app'><h1>Start</h1><p>One decision</p></main>", css: "", js: "" },
          viewport: "desktop",
          checkBar: [{ kind: "console-error", checkId: "chk_onb00001", label: "No console errors", maxErrors: 0 }],
        },
      },
      cleoAgent.token,
    );
    expect(cleoDraft.envelope.ok, cleoDraft.text).toBe(true);
    const cleoProposal = (cleoDraft.envelope.output as { proposal: { id: string; payload: Record<string, unknown> } })
      .proposal;
    const protoHead2 = await landAndAccept(request, room.room.id, ana.token, {
      objectId: prototype.id,
      baseRevisionId: protoHead1,
      payload: cleoProposal.payload,
      proposalId: cleoProposal.id,
      rationale: "Landing the source change first.",
    });
    // Ben's agent sees it in its own inbox, with the base it wrote against and the
    // head that moved under it, and a reason it can act on.
    const inbox = await mcpCallTool(request, "read_attention", { roomId: room.room.id }, benAgent.token);
    expect(inbox.envelope.ok, inbox.text).toBe(true);
    const stale = attentionEntries(inbox).find(
      (entry) => entry["kind"] === "stale-proposal" && entry["proposalId"] === benProposal.id,
    );
    expect(stale, "a proposal the room moved under must appear in its author's attention").toBeDefined();
    expect(stale?.["baseRevisionId"], "the inbox must name the base it was drafted on").toBe(protoHead1);
    expect(stale?.["headRevisionId"], "the inbox must name the head that superseded it").toBe(protoHead2);
    expect(String(stale?.["reason"] ?? "").length, "the entry must carry a reason").toBeGreaterThan(10);

    // The re-base: one call, and the checks re-run on the merged draft.
    const rebase = await request.post(
      `${ROOM_URL}/rooms/${room.room.id}/proposals/${benProposal.id}/rebase`,
      { headers: { authorization: `Bearer ${benAgent.token}` }, data: {} },
    );
    expect(rebase.status(), `re-basing a stale proposal: ${await rebase.text()}`).toBe(200);
    const rebased = (await rebase.json()) as {
      status: string;
      proposal: {
        id: string;
        baseRevisionId: string;
        payload: { title: string; source: { html: string; css: string; js: string } };
      };
      previousBaseRevisionId: string;
      headRevisionId: string;
      diff: { entries: Array<{ path: string }> };
      run: { status: string; objectId: string } | null;
    };
    expect(rebased.status).toBe("rebased");
    expect(rebased.proposal.id, "a re-base keeps the proposal's identity").toBe(benProposal.id);
    expect(rebased.previousBaseRevisionId).toBe(protoHead1);
    expect(rebased.proposal.baseRevisionId, "the draft now names the head it was merged onto").toBe(protoHead2);
    expect(rebased.headRevisionId).toBe(protoHead2);
    expect(
      (rebased.proposal.payload as { source: { js: string } }).source.js,
      "the author's own section survives the merge",
    ).toContain("pushState");
    expect(
      (rebased.proposal.payload as { source: { html: string } }).source.html,
      "the section the head moved keeps the head's value",
    ).toContain("One decision");
    expect(rebased.run, "the re-base must re-run the card's checks").not.toBeNull();
    expect(rebased.run?.status, "the re-run checks must pass before a human is asked to accept").toBe("passed");
    expect(rebased.run?.objectId).toBe(prototype.id);
    expect(
      rebased.diff.entries.map((entry) => entry.path),
      "the diff the human reads is the merge, not the whole draft",
    ).toContain("source.js");

    // The stale entry is gone: the proposal is current again.
    const afterRebase = await mcpCallTool(request, "read_attention", { roomId: room.room.id }, benAgent.token);
    expect(
      attentionEntries(afterRebase).some(
        (entry) => entry["kind"] === "stale-proposal" && entry["proposalId"] === benProposal.id,
      ),
      "a re-based proposal must leave the stale inbox",
    ).toBe(false);

    // Ana, a human, lands and accepts the re-based proposal against the head it now
    // names. No agent ever held this step.
    const acceptedHead = await landAndAccept(request, room.room.id, ana.token, {
      objectId: prototype.id,
      baseRevisionId: protoHead2,
      payload: rebased.proposal.payload,
      proposalId: benProposal.id,
      rationale: "Re-based and green.",
    });
    expect(acceptedHead, "acceptance must move the head").not.toBe(protoHead2);

    // ---------------------------------------- 5. the agents collaborate on the work
    const pinned = await mcpCallTool(
      request,
      "comment_pin",
      {
        roomId: room.room.id,
        objectId: prototype.id,
        revisionId: acceptedHead,
        x: 100,
        y: 60,
        body: "The mobile pass will need this header to wrap; the brief's second goal depends on it.",
      },
      benAgent.token,
    );
    expect(pinned.envelope.ok, pinned.text).toBe(true);
    const comment = (pinned.envelope.output as { comment: { id: string } }).comment;

    const replied = await mcpCallTool(
      request,
      "reply_comment",
      { roomId: room.room.id, commentId: comment.id, body: "Agreed — I'll wrap it in the next pass." },
      anaAgent.token,
    );
    expect(replied.envelope.ok, replied.text).toBe(true);
    expect((replied.envelope.output as { comment: { parentCommentId: string | null } }).comment.parentCommentId).toBe(
      comment.id,
    );

    const requested = await mcpCallTool(
      request,
      "request_review",
      {
        roomId: room.room.id,
        objectId: prototype.id,
        revisionId: acceptedHead,
        reviewerSponsorId: ana.sponsor.id,
      },
      benAgent.token,
    );
    expect(requested.envelope.ok, requested.text).toBe(true);
    const review = (requested.envelope.output as { review: { id: string; revisionId: string } }).review;
    expect(review.revisionId, "the review is pinned to the accepted revision").toBe(acceptedHead);

    const verdict = await mcpCallTool(
      request,
      "record_review_verdict",
      {
        roomId: room.room.id,
        reviewId: review.id,
        verdict: "changes_suggested",
        findings: [
          { severity: "major", message: "The header needs to wrap before the mobile pass can ship." },
        ],
      },
      anaAgent.token,
    );
    expect(verdict.envelope.ok, verdict.text).toBe(true);
    expect((verdict.envelope.output as { review: { verdict: string } }).review.verdict).toBe("changes_suggested");

    // The reviewer's agent cannot approve its own review: that is a human's act.
    const reviewsBefore = count("SELECT COUNT(*) FROM reviews WHERE room_id = ?", room.room.id);
    const approveAttempt = await mcpCallTool(
      request,
      "record_review_verdict",
      { roomId: room.room.id, reviewId: review.id, verdict: "approved", findings: [] },
      anaAgent.token,
    );
    expect(approveAttempt.envelope.ok, "an agent must never approve").toBe(false);
    expect(approveAttempt.envelope.error?.code).toBe("unauthorized");
    expect(approveAttempt.envelope.error?.message ?? "").toContain("human-only");
    expect(
      count("SELECT COUNT(*) FROM reviews WHERE room_id = ?", room.room.id),
      "a refused approval must not write a review row",
    ).toBe(reviewsBefore);

    // ------------------------------------- 6. promotion stayed a human's, throughout
    const decisions = query<{ kind: string; decided_by_json: string }>(
      "SELECT kind, decided_by_json FROM decisions WHERE room_id = ?",
      room.room.id,
    );
    expect(decisions.length, "the journey has exactly the two human acceptances").toBe(2);
    for (const decision of decisions) {
      const actor = JSON.parse(decision.decided_by_json) as { kind: string };
      expect(actor.kind, "every decision in this run was made by a human").toBe("human");
    }
    // The head the agents' work produced is the head a human accepted, not one an
    // agent wrote.
    const prototypeObject = await mcpCallTool(
      request,
      "read_object",
      { objectId: prototype.id },
      benAgent.token,
    );
    const revisions = (prototypeObject.envelope.output as { revisions: Array<{ revisionId: string; author: { kind: string } }> })
      .revisions;
    expect(
      revisions.map((revision) => revision.author.kind),
      "the scaffold came from Ana's agent; every landed revision came from a human",
    ).toEqual(["agent", "human", "human"]);
    expect(revisions.at(-1)?.revisionId, "the head is the revision Ana accepted").toBe(acceptedHead);

    // ------------------------------------------------------- 7. the export tells the truth
    // An open draft and a private note that must never reach the kit.
    const openDraft = await mcpCallTool(
      request,
      "propose_revision",
      {
        objectId: prototype.id,
        baseRevisionId: acceptedHead,
        payload: {
          type: "prototype",
          title: "OPEN-DRAFT-MARKER not accepted",
          source: { html: "<main>OPEN-DRAFT-MARKER</main>", css: "", js: "" },
          viewport: "desktop",
          checkBar: [{ kind: "console-error", checkId: "chk_onb00001", label: "No console errors", maxErrors: 0 }],
        },
      },
      benAgent.token,
    );
    expect(openDraft.envelope.ok, openDraft.text).toBe(true);
    const privateNote = await mcpCallTool(
      request,
      "comment_pin",
      {
        roomId: room.room.id,
        objectId: prototype.id,
        revisionId: acceptedHead,
        x: 5,
        y: 5,
        body: "PRIVATE-NOTE-MARKER: internal, do not ship.",
      },
      benAgent.token,
    );
    expect(privateNote.envelope.ok, privateNote.text).toBe(true);

    const pull = await mcpCallTool(
      request,
      "kiln_pull_accepted",
      { roomId: room.room.id, objectIds: [brief.id, prototype.id, tasks.id] },
      anaAgent.token,
    );
    expect(pull.envelope.ok, pull.text).toBe(true);
    const kit = (pull.envelope.output as {
      kit: {
        specMarkdown: string;
        prototypes: Array<{ objectId: string; revisionId: string; title: string; source: { html: string; js: string } }>;
        tasks: Array<{ objectId: string; rows: Array<{ title: string }> }>;
      };
    }).kit;

    expect(kit.specMarkdown, "the kit carries the accepted brief").toContain("Onboarding revamp");
    expect(kit.specMarkdown).toContain("One screen, one decision");
    expect(kit.prototypes, "exactly the one accepted prototype").toHaveLength(1);
    expect(kit.prototypes[0]?.objectId).toBe(prototype.id);
    expect(kit.prototypes[0]?.revisionId, "the kit carries the accepted revision").toBe(acceptedHead);
    expect(kit.prototypes[0]?.title).toBe("Prototype beside the brief");
    expect(kit.prototypes[0]?.source.html, "the kit carries the accepted source").toContain("One decision");
    expect(kit.prototypes[0]?.source.js, "and the behaviour the agents merged in").toContain("pushState");
    expect(kit.tasks, "the kit carries the tasks card").toHaveLength(1);
    expect(kit.tasks[0]?.rows.map((row) => row.title)).toEqual(["Wire the first screen", "Ship the mobile pass"]);

    const serialized = JSON.stringify(kit);
    expect(serialized, "an open draft must not reach the export").not.toContain("OPEN-DRAFT-MARKER");
    expect(serialized, "a comment is not part of the accepted work").not.toContain("PRIVATE-NOTE-MARKER");

    // And the brief's own head never moved: only a human decision moves a head.
    expect(await headOf(request, room.room.id, cleo.token, brief.id)).toBe(briefHead);
  });
});
