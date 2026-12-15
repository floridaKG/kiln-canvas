import { expect, test } from "@playwright/test";
import {
  AGENT_SCOPES,
  ROOM_URL,
  createBrief,
  createRoom,
  issueAgentToken,
  mcpCallTool,
  mcpInitialize,
} from "./support/kiln.js";

/**
 * W3 — B3: `read_attention` over the real authority.
 *
 * The tool is the sponsor-scoped attention query the REST surface already serves,
 * reached by an agent: it learns that its own proposal is waiting for a human
 * decision without re-reading the room, and a sponsor with nothing pending gets an
 * empty list rather than an error it has to interpret.
 */

interface AttentionOutput {
  roomId: string;
  sponsorId: string;
  actor: { kind: string; sponsorId: string };
  seq: number;
  entries: Array<{ seq: number; entry: Record<string, unknown> }>;
}

test.describe("W3 — read_attention (B3)", () => {
  test("reports the sponsor's open proposal, pinned to its revision", async ({ request }) => {
    const created = await createRoom(request, "B3 attention");
    const brief = await createBrief(request, created.room.id, created.token, "Attention brief");
    const briefId = brief.id;
    const agent = await issueAgentToken(request, created.room.id, created.token, AGENT_SCOPES, "b3-agent");
    const ownerAgent = await issueAgentToken(request, created.room.id, created.token, AGENT_SCOPES, "b3-owner-agent");
    await mcpInitialize(request, agent.token);

    const before = await mcpCallTool(request, "read_attention", { roomId: created.room.id }, ownerAgent.token);
    expect(before.envelope.ok, before.text).toBe(true);
    expect((before.envelope.output as unknown as AttentionOutput).entries).toEqual([]);

    const object = await mcpCallTool(request, "read_object", { objectId: briefId }, agent.token);
    const head = (object.envelope.output as { headRevisionId: string }).headRevisionId;

    const proposal = await mcpCallTool(
      request,
      "propose_revision",
      {
        objectId: briefId,
        baseRevisionId: head,
        payload: {
          type: "brief",
          title: "Attention brief, revised",
          bodyMarkdown: "A tighter brief.",
          goals: [],
          constraints: [],
          openQuestions: [],
        },
      },
      agent.token,
    );
    expect(proposal.envelope.ok, proposal.text).toBe(true);
    const proposalId = (proposal.envelope.output as { proposal: { id: string } }).proposal.id;

    const after = await mcpCallTool(request, "read_attention", { roomId: created.room.id }, ownerAgent.token);
    expect(after.envelope.ok, after.text).toBe(true);
    const report = after.envelope.output as unknown as AttentionOutput;
    expect(report.sponsorId).toBe(created.sponsor.id);
    expect(report.entries).toHaveLength(1);

    const [entry] = report.entries;
    expect(entry?.entry["kind"]).toBe("proposal-awaiting-human-decision");
    expect(entry?.entry["objectId"]).toBe(briefId);
    expect(entry?.entry["revisionId"]).toBe(head);
    expect(entry?.entry["proposalId"]).toBe(proposalId);
    expect((entry?.entry["author"] as { kind: string }).kind).toBe("agent");
    // The sequence tells the agent what moved since: the proposal itself.
    expect(entry?.seq).toBeGreaterThan(0);
    expect(report.seq).toBeGreaterThanOrEqual(entry?.seq ?? 0);
  });

  test("an agent cannot use it to read another room", async ({ request }) => {
    const mine = await createRoom(request, "B3 mine");
    await createBrief(request, mine.room.id, mine.token, "Mine");
    const other = await createRoom(request, "B3 other");
    const agent = await issueAgentToken(request, mine.room.id, mine.token, AGENT_SCOPES, "b3-cross");
    await mcpInitialize(request, agent.token);

    const refused = await mcpCallTool(request, "read_attention", { roomId: other.room.id }, agent.token);
    expect(refused.envelope.ok).toBe(false);
    expect(refused.envelope.error?.code).toBe("unauthorized");
    expect(refused.text).not.toContain(other.room.id);

    // Its own room still answers, so the refusal was about the room.
    const own = await mcpCallTool(request, "read_attention", { roomId: mine.room.id }, agent.token);
    expect(own.envelope.ok, own.text).toBe(true);
  });

  test("the REST attention route and the tool agree for the same sponsor", async ({ request }) => {
    const created = await createRoom(request, "B3 parity");
    await createBrief(request, created.room.id, created.token, "Parity brief");
    const agent = await issueAgentToken(request, created.room.id, created.token, AGENT_SCOPES, "b3-parity");
    await mcpInitialize(request, agent.token);

    const rest = await request.get(`${ROOM_URL}/rooms/${created.room.id}/attention`, {
      headers: { authorization: `Bearer ${created.token}` },
    });
    expect(rest.status(), await rest.text()).toBe(200);
    const restReport = (await rest.json()) as { entries: Array<{ kind: string }>; sponsorId: string };

    const tool = await mcpCallTool(request, "read_attention", { roomId: created.room.id }, agent.token);
    const toolReport = tool.envelope.output as unknown as AttentionOutput;
    expect(toolReport.sponsorId).toBe(restReport.sponsorId);
    expect(toolReport.entries.map((entry) => entry.entry["kind"])).toEqual(
      restReport.entries.map((entry) => entry.kind),
    );
  });
});
