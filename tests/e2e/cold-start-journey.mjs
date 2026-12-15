#!/usr/bin/env node
/**
 * The hero journey, over the authority's own HTTP surface.
 *
 * This is the run a judge would click through — create a room, invite a member,
 * place a brief and a prototype, propose and promote a revision as a human, write
 * live room state, pin a comment, pull the export kit, then load the canvas — but
 * driven end to end by a script so a cold start can prove it without a browser.
 *
 * Every token is minted inside this run. Nothing here reads a fixture, a saved
 * cookie or a checked-in secret: the room's owner token comes out of the create
 * call and the agent token is issued by the owner a few steps later.
 *
 * Exit code is the contract: 0 only if every step answered what it promised.
 */

const AUTHORITY = (process.env["KILN_AUTHORITY_URL"] ?? "").replace(/\/+$/, "");
const CANVAS = (process.env["KILN_CANVAS_URL"] ?? "").replace(/\/+$/, "");

if (AUTHORITY === "" || CANVAS === "") {
  console.error("KILN_AUTHORITY_URL and KILN_CANVAS_URL are required");
  process.exit(2);
}

const STEP_START = Date.now();
const started = new Map();

function begin(name) {
  started.set(name, Date.now());
  return name;
}

function done(name) {
  const ms = Date.now() - (started.get(name) ?? Date.now());
  console.log(`  ok   ${name.padEnd(58)} ${String(ms).padStart(6)} ms`);
}

async function step(name, body) {
  begin(name);
  try {
    const value = await body();
    done(name);
    return value;
  } catch (error) {
    const ms = Date.now() - (started.get(name) ?? Date.now());
    console.log(`  FAIL ${name.padEnd(58)} ${String(ms).padStart(6)} ms`);
    throw error;
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function call(method, path, options = {}) {
  const { token, body, base = AUTHORITY, headers = {} } = options;
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      accept: "application/json, text/event-stream",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (response.status < 200 || response.status > 299) {
    throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 400)}`);
  }
  return text.length === 0 ? null : JSON.parse(text);
}

/** The mounted MCP surface answers as JSON or as SSE frames; both are the same body. */
async function callTool(token, name, args) {
  const response = await fetch(`${AUTHORITY}/mcp`, {
    method: "POST",
    headers: {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`tools/call ${name} answered ${response.status}: ${text.slice(0, 400)}`);
  const frames = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .filter(Boolean);
  const body = JSON.parse(frames.at(-1) ?? text);
  const envelope = JSON.parse(body.result?.content?.[0]?.text ?? "{}");
  if (envelope.ok !== true) throw new Error(`tools/call ${name} refused: ${JSON.stringify(envelope.error)}`);
  return envelope.output;
}

const SOURCE_V1 = {
  html: [
    '<main id="app">',
    '  <h1 id="hero">Welcome to Kiln</h1>',
    '  <p class="lead">Pull the accepted spec, not a screenshot of it.</p>',
    '  <button type="button" id="cta">Start the build</button>',
    "</main>",
  ].join("\n"),
  css: [
    "body { margin: 0; font-family: system-ui, sans-serif; background: #ffffff; }",
    "#hero { color: #111111; background-color: #ffffff; margin: 0; }",
  ].join("\n"),
  js: 'document.body.dataset.ready = "1";',
};

const SOURCE_V2 = {
  ...SOURCE_V1,
  html: SOURCE_V1.html.replace("Welcome to Kiln", "Welcome to the cold start"),
};

const CHECK_BAR = [
  { kind: "console-error", checkId: "chk_cold0001", label: "Loads without a console error", maxErrors: 0 },
  {
    kind: "overflow",
    checkId: "chk_cold0002",
    label: "Nothing overflows a 390px phone",
    viewportWidth: 390,
    maxHorizontalOverflowPx: 0,
  },
  {
    kind: "contrast",
    checkId: "chk_cold0003",
    label: "The hero heading clears 4.5:1 contrast",
    selector: "#hero",
    minRatio: 4.5,
  },
  {
    kind: "dom-assertion",
    checkId: "chk_cold0004",
    label: "The hero greets the reader",
    selector: "#hero",
    assertion: "text-equals",
    expected: "Welcome to Kiln",
  },
];

const AGENT_SCOPES = ["room:read", "object:read", "object:write", "revision:propose", "review:request"];

async function main() {
  const room = await step("create a room", async () => {
    const created = await call("POST", "/rooms", {
      body: { name: "Cold start", owner: { displayName: "Ada Lovelace", color: "#3b82f6", badge: "ada-1" } },
    });
    assert(typeof created.room?.id === "string", "the room has no id");
    assert(typeof created.token === "string" && created.token.length > 20, "the owner token is missing");
    return created;
  });
  const owner = room.token;
  const roomId = room.room.id;

  await step("invite a member by code, and have them join", async () => {
    const invite = await call("POST", `/rooms/${roomId}/invites`, { token: owner, body: { role: "member" } });
    assert(typeof invite.code === "string", "the invite has no code");
    const joined = await call("POST", `/invites/${invite.code}/join`, {
      body: { displayName: "Grace Hopper" },
    });
    assert(joined.token !== owner, "the member received the owner's token");
    assert(joined.sponsor?.displayName === "Grace Hopper", "the member joined as someone else");
    return joined;
  });

  const brief = await step("place a brief card", async () => {
    const card = await call("POST", `/rooms/${roomId}/cards`, {
      token: owner,
      body: {
        content: {
          type: "brief",
          title: "Cold start brief",
          bodyMarkdown: "A fresh clone must boot, run the journey and hand back a kit.",
          goals: [{ id: "itm_cold0001", label: "One command, no local setup", done: false }],
          constraints: [{ id: "itm_cold0002", label: "Works at 390px", done: true }],
          openQuestions: [],
        },
        x: 40,
        y: 40,
        width: 360,
        height: 240,
        zIndex: 1,
      },
    });
    assert(typeof card.id === "string", "the brief has no id");
    return card;
  });

  const prototype = await step("place a prototype card with a check bar", async () => {
    const card = await call("POST", `/rooms/${roomId}/cards`, {
      token: owner,
      body: {
        content: {
          type: "prototype",
          title: "Hero panel",
          source: SOURCE_V1,
          viewport: "desktop",
          checkBar: CHECK_BAR,
        },
        x: 440,
        y: 40,
        width: 360,
        height: 300,
        zIndex: 2,
      },
    });
    assert(typeof card.id === "string", "the prototype has no id");
    return card;
  });

  const history = await call("GET", `/rooms/${roomId}/cards/${prototype.id}/history`, { token: owner });
  const head = history.headRevisionId;
  assert(typeof head === "string", "the prototype has no head revision");

  const agent = await step("mint a fresh agent token inside the run", async () => {
    const issued = await call("POST", `/rooms/${roomId}/tokens`, {
      token: owner,
      body: { agentLabel: "cold-start-agent", scopes: AGENT_SCOPES, ttlSeconds: 900 },
    });
    assert(typeof issued.token === "string", "the agent token is missing");
    assert(issued.token !== owner, "the agent was handed the owner's token");
    return issued;
  });

  const proposal = await step("an agent proposes a revision", async () => {
    const created = await call("POST", `/rooms/${roomId}/proposals`, {
      token: agent.token,
      body: {
        draft: {
          objectId: prototype.id,
          baseRevisionId: head,
          payload: { type: "prototype", title: "Hero panel", source: SOURCE_V2, viewport: "desktop", checkBar: CHECK_BAR },
        },
        origin: { kind: "direct" },
      },
    });
    assert(created.status === "open", `the proposal is ${created.status}, not open`);
    return created;
  });

  const landed = await step("a human lands the proposal as a revision", async () => {
    const revision = await call("POST", `/rooms/${roomId}/cards/${prototype.id}/revisions`, {
      token: owner,
      body: { payload: proposal.payload, baseRevisionId: head },
    });
    assert(revision.parentRevisionId === head, "the landed revision does not descend from the head");
    return revision;
  });

  await step("a human accepts the proposal by decision", async () => {
    const decision = await call("POST", `/rooms/${roomId}/decisions`, {
      token: owner,
      body: {
        objectId: prototype.id,
        revisionId: landed.revisionId,
        baseRevisionId: landed.revisionId,
        kind: "approve",
        rationale: "the cold start keeps the welcome copy",
        proposalId: proposal.id,
      },
    });
    assert(decision.kind === "approve", "the decision is not an approve");
    const snapshot = await call("GET", `/rooms/${roomId}`, { token: owner });
    const accepted = (snapshot.proposals ?? []).find((entry) => entry.id === proposal.id);
    assert(accepted?.status === "accepted", `the proposal is ${accepted?.status}, not accepted`);
    return decision;
  });

  await step("write live room state from the prototype", async () => {
    const written = await call("PUT", `/rooms/${roomId}/state`, {
      token: owner,
      body: { cardId: prototype.id, patch: { ctaClicks: { value: 1 } } },
    });
    assert(written.state?.stateSeq >= 1, "the state write carried no sequence");
    const snapshot = await call("GET", `/rooms/${roomId}`, { token: owner });
    const entries = snapshot.state?.entries ?? {};
    assert(Object.keys(entries).length > 0, "the state did not reach the snapshot");
    return written;
  });

  await step("pin a comment to the accepted revision", async () => {
    const comment = await call("POST", `/rooms/${roomId}/comments`, {
      token: owner,
      body: {
        anchor: { x: 120, y: 80, objectId: prototype.id, revisionId: landed.revisionId },
        body: "This is the copy the kit should ship.",
        parentCommentId: null,
      },
    });
    assert(typeof comment.id === "string", "the comment has no id");
    return comment;
  });

  const kit = await step("pull the accepted kit through the MCP surface", async () => {
    const output = await callTool(agent.token, "kiln_pull_accepted", {
      roomId,
      objectIds: [brief.id, prototype.id],
    });
    const pulled = output.kit;
    assert(typeof pulled?.specMarkdown === "string" && pulled.specMarkdown.length > 0, "the kit has no SPEC.md");
    assert(pulled.prototypes?.[0]?.revisionId === landed.revisionId, "the kit ships a revision nobody accepted");
    assert(
      pulled.tests?.[0]?.path === "tests/kiln.spec.ts",
      "the kit carries no generated Playwright test",
    );
    // The landed copy says "Welcome to the cold start", so the check that expects
    // the original greeting no longer holds: the kit must name the assertions the
    // accepted revision passes, and must not ship the one it fails.
    assert(
      pulled.tests[0].content.includes("Loads without a console error"),
      "the generated test does not name the checks it protects",
    );
    assert(
      !pulled.tests[0].content.includes("The hero greets the reader"),
      "the kit shipped a test for a check the accepted source fails",
    );
    return pulled;
  });

  await step("the canvas serves the app", async () => {
    const response = await fetch(`${CANVAS}/`);
    const html = await response.text();
    assert(response.status === 200, `the canvas answered ${response.status}`);
    assert(html.includes('id="root"'), "the canvas did not serve the app shell");
    const runtime = await fetch(`${CANVAS}/kiln-runtime.js`);
    assert(runtime.status === 200, `the sandbox runtime answered ${runtime.status}`);
    return null;
  });

  await step("the canvas reaches the authority through its proxy", async () => {
    const proxied = await call("GET", `/rooms/${roomId}`, { token: owner, base: CANVAS });
    assert(proxied.room?.id === roomId, "the proxy answered for a different room");
    return proxied;
  });

  console.log(
    `  --   ${"journey complete".padEnd(58)} ${String(Date.now() - STEP_START).padStart(6)} ms  ` +
      `(room ${roomId}, kit ${kit.prototypes.length} prototype / ${kit.tests.length} test file)`,
  );
}

main().catch((error) => {
  console.error(`  journey failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
