/**
 * L08 agent journey — the receipt.
 *
 * Boots the **real** room authority (`apps/server`, REST + WebSocket + SQLite),
 * seeds a room through its public API, mints a real agent token, then drives the
 * same journey twice: once over the real stdio adapter (`dist/src/bin/stdio.js`)
 * and once over the real Streamable HTTP adapter (`dist/src/bin/http.js`).
 *
 * Tokens are verified by introspection, because production tokens are opaque
 * secrets the authority stores hashed — nothing here shares a secret with the
 * adapter.
 *
 * Every assertion is cross-checked against a second read or a second transport;
 * the script exits non-zero on the first failure and writes its transcript to
 * `receipts/l08-agent-journey.txt`.
 *
 *   pnpm --filter @kiln/mcp-server prove
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Walks up from this file until the monorepo root (which owns apps/server). */
function findRepoRoot(start: string): string {
  let current = start;
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(current, "apps", "server", "src", "main.ts"))) return current;
    current = dirname(current);
  }
  throw new Error(`could not find the repository root from ${start}`);
}

/** The package root: the nearest directory with this package.json. */
function findPackageRoot(start: string): string {
  let current = start;
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(current, "package.json"))) return current;
    current = dirname(current);
  }
  throw new Error(`could not find the package root from ${start}`);
}

const PACKAGE_ROOT = findPackageRoot(HERE);
const REPO_ROOT = findRepoRoot(HERE);
const STDIO_BIN = join(PACKAGE_ROOT, "dist", "src", "bin", "stdio.js");
const HTTP_BIN = join(PACKAGE_ROOT, "dist", "src", "bin", "http.js");
const SERVER_MAIN = join(REPO_ROOT, "apps", "server", "src", "main.ts");
const DB_PATH = join(PACKAGE_ROOT, ".tmp", `l08-${process.pid}-${Date.now()}.sqlite`);
const RECEIPT = join(PACKAGE_ROOT, "receipts", "l08-agent-journey.txt");

const lines: string[] = [];
let failures = 0;

function log(line = ""): void {
  lines.push(line);
  process.stdout.write(`${line}\n`);
}

function check(ok: boolean, label: string, detail = ""): void {
  if (ok) {
    log(`  PASS  ${label}${detail === "" ? "" : ` — ${detail}`}`);
    return;
  }
  failures += 1;
  log(`  FAIL  ${label}${detail === "" ? "" : ` — ${detail}`}`);
}

async function waitForPort(proc: ChildProcess, pattern: RegExp, timeoutMs = 30_000): Promise<RegExpMatchArray> {
  let buffer = "";
  return await new Promise<RegExpMatchArray>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${pattern}; saw: ${buffer}`)), timeoutMs);
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString();
      const match = pattern.exec(buffer);
      if (match) {
        clearTimeout(timer);
        resolve(match);
      }
    };
    proc.stderr?.on("data", onData);
    proc.stdout?.on("data", onData);
    proc.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`process exited with ${code} before matching ${pattern}; saw: ${buffer}`));
    });
  });
}

interface Seeded {
  roomId: string;
  ownerToken: string;
  ownerSponsorId: string;
  briefId: string;
  briefRevisionId: string;
  agentToken: string;
  readOnlyToken: string;
  otherRoomId: string;
  otherRoomToken: string;
  loopId: string;
  prototypeId: string;
}

async function call(base: string, method: string, path: string, body?: unknown, token?: string): Promise<unknown> {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status} ${text}`);
  return JSON.parse(text) as unknown;
}

async function seed(base: string): Promise<Seeded> {
  const created = (await call(base, "POST", "/rooms", {
    name: "L08 journey room",
    owner: { displayName: "Ada Lovelace", color: "#3b82f6", badge: "ada-1" },
  })) as { room: { id: string }; sponsor: { id: string }; token: string };

  const brief = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/cards`,
    {
      content: {
        type: "brief",
        title: "W1 brief",
        bodyMarkdown: "The shared canvas is the product.",
        goals: [{ id: "itm_goal0001", label: "Sync two browsers", done: false }],
        constraints: [],
        openQuestions: [],
      },
      x: 40,
      y: 40,
      width: 360,
      height: 240,
      zIndex: 1,
    },
    created.token,
  )) as { id: string; currentRevisionId?: string };

  const history = (await call(base, "GET", `/rooms/${created.room.id}/history`, undefined, created.token)) as {
    revisions: Array<{ revisionId: string; objectId: string; seq: number }>;
  };
  const briefRevision = history.revisions
    .filter((revision) => revision.objectId === brief.id)
    .sort((a, b) => a.seq - b.seq)
    .at(-1);

  const agent = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/tokens`,
    {
      agentLabel: "l08-journey-agent",
      scopes: ["room:read", "object:read", "object:write", "revision:propose", "review:request"],
      ttlSeconds: 3600,
    },
    created.token,
  )) as { token: string };

  const readOnly = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/tokens`,
    { agentLabel: "l08-readonly", scopes: ["room:read"], ttlSeconds: 3600 },
    created.token,
  )) as { token: string };

  // A loop may only measure a prototype, so the room needs one.
  const prototype = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/cards`,
    {
      content: {
        type: "prototype",
        title: "W1 prototype",
        source: { html: "<main><h1>Kiln</h1></main>", css: "", js: "" },
        viewport: "desktop",
        checkBar: [
          {
            kind: "dom-assertion",
            checkId: "chk_heading001",
            label: "heading exists",
            selector: "h1",
            assertion: "exists",
          },
        ],
      },
      x: 460,
      y: 40,
      width: 420,
      height: 320,
      zIndex: 2,
    },
    created.token,
  )) as { id: string };

  const loop = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/loops`,
    { objectId: prototype.id, metricName: "conversion", direction: "maximize", iterationBudget: 12 },
    created.token,
  )) as { loop: { id: string } };

  const other = (await call(base, "POST", "/rooms", {
    name: "L08 other room",
    owner: { displayName: "Grace Hopper", color: "#b4522d", badge: "grace-1" },
  })) as { room: { id: string }; token: string };
  const otherAgent = (await call(
    base,
    "POST",
    `/rooms/${other.room.id}/tokens`,
    { agentLabel: "l08-other-agent", scopes: ["room:read", "object:read"], ttlSeconds: 3600 },
    other.token,
  )) as { token: string };

  return {
    roomId: created.room.id,
    ownerToken: created.token,
    ownerSponsorId: created.sponsor.id,
    briefId: brief.id,
    briefRevisionId: briefRevision?.revisionId ?? "",
    agentToken: agent.token,
    readOnlyToken: readOnly.token,
    otherRoomId: other.room.id,
    otherRoomToken: otherAgent.token,
    loopId: loop.loop.id,
    prototypeId: prototype.id,
  };
}

interface Envelope {
  ok: boolean;
  output?: Record<string, unknown>;
  error?: { code: string; message: string; requiredScope?: string | null; retryable?: boolean };
}

async function tool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Envelope & { isError: boolean; raw: string }> {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  const text = result.content?.find((block) => block.type === "text")?.text ?? "";
  const isError = result.isError === true;
  try {
    return { ...(JSON.parse(text) as Envelope), isError, raw: text };
  } catch {
    return { ok: false, error: { code: "unparsable", message: text }, isError, raw: text };
  }
}

async function journey(
  label: string,
  client: Client,
  seeded: Seeded,
  rest: { base: string; readProposals: () => Promise<Array<{ id: string; status: string; author: { kind: string } }>> },
  refusalClients: { crossRoom: Client; readOnly: Client },
): Promise<void> {
  log(`\n=== ${label} ===`);

  const tools = (await client.listTools()).tools.map((entry) => entry.name);
  check(tools.length === 8, "tools/list", `${tools.length} tools: ${tools.join(", ")}`);
  check(
    !tools.some((name) => /approve|decline|restore|merge/.test(name)),
    "no promotion tool on the agent surface",
  );

  const room = await tool(client, "read_room", { roomId: seeded.roomId });
  const roomOutput = room.output ?? {};
  const roomMeta = roomOutput["room"] as { id: string; ownerSponsorId: string } | undefined;
  check(room.ok && roomMeta?.id === seeded.roomId, "read_room", `room ${roomMeta?.id}`);
  const sponsors = (roomOutput["sponsors"] as Array<{ id: string }> | undefined) ?? [];
  check(
    sponsors.some((sponsor) => sponsor.id === seeded.ownerSponsorId),
    "read_room scoped to the token's sponsor",
    `${sponsors.length} sponsor(s)`,
  );

  // ---- place_card_beside: the L08 proof -----------------------------------
  const placed = await tool(client, "place_card_beside", {
    roomId: seeded.roomId,
    besideObjectId: seeded.briefId,
    type: "tasks",
    offset: { x: 24, y: 0 },
  });
  const placedCard = placed.output?.["card"] as { id: string; type: string; x: number; y: number } | undefined;
  check(placed.ok && placedCard !== undefined, "place_card_beside", `card ${placedCard?.id} (${placedCard?.type})`);

  const briefInRoom = (
    (roomOutput["cards"] as Array<{ id: string; x: number; y: number; width: number }> | undefined) ?? []
  ).find((card) => card.id === seeded.briefId);
  // "Beside" is the Brief's right edge plus the offset, not its origin: the card
  // must not overlap the Brief it was placed next to.
  const expectedX = briefInRoom === undefined ? Number.NaN : briefInRoom.x + briefInRoom.width + 24;
  check(
    placedCard !== undefined && placedCard.x === expectedX && placedCard.y === briefInRoom?.y,
    "placed beside the Brief at the requested offset",
    `brief (${briefInRoom?.x},${briefInRoom?.y},w${briefInRoom?.width}) -> card (${placedCard?.x},${placedCard?.y}), expected x ${expectedX}`,
  );

  // The revision link must be real, so read it back instead of trusting the echo.
  const readBack = await tool(client, "read_object", { objectId: placedCard?.id ?? "" });
  const readBackCard = readBack.output?.["card"] as { id: string; type: string } | undefined;
  const headRevisionId = readBack.output?.["headRevisionId"] as string | undefined;
  const revisions = (readBack.output?.["revisions"] as Array<{
    revisionId: string;
    objectId: string;
    seq: number;
    parentRevisionId: string | null;
    contentHash?: string;
  }>) ?? [];
  check(readBackCard?.id === placedCard?.id, "read_object returns the new card", `${readBackCard?.id}`);
  check(headRevisionId !== undefined && headRevisionId.length > 0, "card names its head revision", headRevisionId);
  check(
    revisions.length === 1 &&
      revisions[0]?.revisionId === headRevisionId &&
      revisions[0]?.objectId === placedCard?.id &&
      revisions[0]?.seq === 1 &&
      revisions[0]?.parentRevisionId === null,
    "revision link is exact (revision 1 of this card, no parent)",
    `rev ${revisions[0]?.revisionId} seq ${revisions[0]?.seq}`,
  );

  // ---- propose_revision ---------------------------------------------------
  const proposal = await tool(client, "propose_revision", {
    objectId: placedCard?.id ?? "",
    baseRevisionId: headRevisionId ?? "",
    payload: {
      type: "tasks",
      title: "W1 tasks",
      rows: [
        {
          id: "itm_task0001",
          title: "Two-browser sync",
          owner: null,
          status: "in_progress",
          acceptanceCriteria: [{ id: "itm_crit0001", label: "both tabs show the card", done: false }],
        },
        {
          id: "itm_task0002",
          title: "Reconnect recovery",
          owner: null,
          status: "todo",
          acceptanceCriteria: [],
        },
      ],
    },
  });
  const proposalBody = proposal.output?.["proposal"] as { id: string; status: string; author: { kind: string } } | undefined;
  check(
    proposal.ok && proposalBody?.status === "open",
    "propose_revision",
    proposal.ok ? `proposal ${proposalBody?.id} (${proposalBody?.status})` : `raw: ${proposal.raw.slice(0, 300)}`,
  );
  check(proposalBody?.author.kind === "agent", "proposal authored by the agent", proposalBody?.author.kind ?? "unknown");

  const storedProposals = await rest.readProposals();
  check(
    storedProposals.some((entry) => entry.id === proposalBody?.id && entry.status === "open"),
    "the proposal is open on the authority, not just in the reply",
    `${storedProposals.length} proposal(s) on record`,
  );

  const outcome = await tool(client, "read_outcome", { loopId: seeded.loopId });
  const loop = outcome.output?.["loop"] as { id: string; metricName?: string } | undefined;
  const variants = (outcome.output?.["variants"] as unknown[] | undefined) ?? [];
  const trials = (outcome.output?.["trials"] as unknown[] | undefined) ?? [];
  check(
    outcome.ok && loop?.id === seeded.loopId,
    "read_outcome returns the loop, its variants and its trials",
    outcome.ok ? `loop ${loop?.id} · ${variants.length} variant(s) · ${trials.length} trial(s)` : `raw: ${outcome.raw.slice(0, 200)}`,
  );

  // ---- request_review -----------------------------------------------------
  const review = await tool(client, "request_review", {
    objectId: placedCard?.id ?? "",
    revisionId: headRevisionId ?? "",
    reviewerSponsorId: seeded.ownerSponsorId,
    note: "Two-browser sync is ready for a human look.",
  });
  check(review.ok, "request_review", review.ok ? `pinned to ${headRevisionId}` : `raw: ${review.raw.slice(0, 300)}`);

  // ---- kiln_pull_accepted -------------------------------------------------
  const pull = await tool(client, "kiln_pull_accepted", {
    roomId: seeded.roomId,
    objectIds: [seeded.briefId, placedCard?.id ?? ""],
  });
  // The kit is typed by card kind (briefs / prototypes / tasks), never a raw
  // card dump: only accepted revision payloads are exported.
  // The kit has no "briefs" section: the room's briefs become SPEC.md, and only
  // accepted prototype/tasks payloads are exported beside it.
  const kit = pull.output?.["kit"] as
    | { specMarkdown?: string; prototypes?: unknown[]; tasks?: unknown[] }
    | undefined;
  check(
    pull.ok && (kit?.tasks?.length ?? 0) >= 1 && (kit?.specMarkdown ?? "").includes("W1 brief"),
    "kiln_pull_accepted returns the accepted kit",
    pull.ok
      ? `${kit?.prototypes?.length ?? 0} prototype(s) / ${kit?.tasks?.length ?? 0} tasks · SPEC.md ${(kit?.specMarkdown ?? "").length} chars, quotes the brief`
      : `raw: ${pull.raw.slice(0, 300)}`,
  );

  // ---- refusals -----------------------------------------------------------
  const approve = await tool(client, "approve_revision", { roomId: seeded.roomId, objectId: placedCard?.id ?? "" });
  check(
    approve.isError && /not found/i.test(approve.raw),
    "approve_revision does not exist",
    approve.raw.slice(0, 80),
  );

  const smuggled = await tool(client, "place_card_beside", {
    roomId: seeded.roomId,
    besideObjectId: seeded.briefId,
    type: "tasks",
    offset: { x: 0, y: 0 },
    sponsorId: seeded.ownerSponsorId,
  });
  check(
    smuggled.ok === false && (smuggled.error?.code === "invalid" || smuggled.isError),
    "an argument cannot claim authorship",
    smuggled.ok ? "accepted (!)" : smuggled.raw.slice(0, 140),
  );

  const crossRoom = await tool(refusalClients.crossRoom, "read_room", { roomId: seeded.roomId });
  check(
    crossRoom.ok === false && crossRoom.error?.code === "unauthorized",
    "a token for another room cannot read this room",
    crossRoom.error?.code,
  );

  const outOfScope = await tool(refusalClients.readOnly, "place_card_beside", {
    roomId: seeded.roomId,
    besideObjectId: seeded.briefId,
    type: "tasks",
    offset: { x: 0, y: 0 },
  });
  check(
    outOfScope.ok === false &&
      outOfScope.error?.code === "out-of-scope" &&
      outOfScope.error.requiredScope === "object:write",
    "a read-only token is refused with requiredScope",
    `${outOfScope.error?.code} (needs ${outOfScope.error?.requiredScope})`,
  );

  // The owner lands a newer revision, so the base the agent holds is behind.
  const landed = (await call(
    rest.base,
    "POST",
    `/rooms/${seeded.roomId}/cards/${placedCard?.id ?? ""}/revisions`,
    {
      payload: {
        type: "tasks",
        title: "W1 tasks",
        rows: [
          { id: "itm_task0001", title: "Two-browser sync", owner: null, status: "done", acceptanceCriteria: [] },
        ],
      },
    },
    seeded.ownerToken,
  )) as { revisionId?: string };
  check(landed.revisionId !== undefined, "the owner lands a newer revision", landed.revisionId ?? "none");

  // Proposing against a superseded base is allowed — a proposal is a note against
  // a base, not a write — but it must never move the object's head. The head was
  // advanced by the owner above, so this proposal is visibly behind.
  const behind = await tool(client, "propose_revision", {
    objectId: placedCard?.id ?? "",
    baseRevisionId: headRevisionId ?? "",
    payload: {
      type: "tasks",
      title: "written against the old head",
      rows: [
        { id: "itm_task0003", title: "nope", owner: null, status: "todo", acceptanceCriteria: [] },
      ],
    },
  });
  const behindProposal = behind.output?.["proposal"] as { baseRevisionId?: string; status?: string } | undefined;
  const afterHead = await tool(client, "read_object", { objectId: placedCard?.id ?? "" });
  check(
    behind.ok && behindProposal?.baseRevisionId === headRevisionId && behindProposal?.status === "open",
    "a proposal keeps the base it was written against",
    behind.ok ? `base ${behindProposal?.baseRevisionId} (${behindProposal?.status})` : `raw: ${behind.raw.slice(0, 200)}`,
  );
  check(
    afterHead.output?.["headRevisionId"] === landed.revisionId,
    "proposing never moves the head",
    `head ${String(afterHead.output?.["headRevisionId"])}`,
  );
}

async function connectStdio(seeded: Seeded, base: string): Promise<Client> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [STDIO_BIN],
    cwd: PACKAGE_ROOT,
    stderr: "pipe",
    env: {
      ...process.env,
      KILN_SERVER_URL: base,
      KILN_MCP_TOKEN: seeded.agentToken,
      KILN_MCP_TOKEN_VERIFY: "introspect",
    },
  });
  const client = new Client({ name: "l08-stdio", version: "0.0.0" }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

async function connectHttp(
  seeded: Seeded,
  base: string,
): Promise<{ client: Client; port: string; stop: () => Promise<void> }> {
  const proc = spawn(process.execPath, [HTTP_BIN], {
    cwd: PACKAGE_ROOT,
    env: {
      ...process.env,
      KILN_SERVER_URL: base,
      KILN_MCP_HTTP_HOST: "127.0.0.1",
      KILN_MCP_HTTP_PORT: "0",
      KILN_MCP_HTTP_PATH: "/mcp",
      KILN_MCP_TOKEN_VERIFY: "introspect",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const match = await waitForPort(proc, /http:\/\/127\.0\.0\.1:(\d+)\/mcp/);
  const port = match[1] ?? "0";
  const client = new Client({ name: "l08-http", version: "0.0.0" }, { capabilities: {} });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${seeded.agentToken}` } },
    }),
  );
  return {
    client,
    port,
    stop: async () => {
      await client.close();
      proc.kill("SIGTERM");
    },
  };
}

async function connectHttpAs(token: string, port: string): Promise<Client> {
  const client = new Client({ name: "l08-http-refusal", version: "0.0.0" }, { capabilities: {} });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

async function main(): Promise<void> {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  log("L08 agent journey — real room authority, real stdio and Streamable HTTP adapters");
  // Paths in the receipt are repository-relative: this file is committed.
  log(`node ${process.version} · server apps/server/src/main.ts`);

  const server = spawn(process.execPath, [SERVER_MAIN], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", KILN_DB: DB_PATH },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    const match = await waitForPort(server, /room authority on (http:\/\/[^\s]+)/);
    const base = match[1]!;
    log(`room authority: ${base}`);

    const seeded = await seed(base);
    log(`room ${seeded.roomId} · brief ${seeded.briefId} (rev ${seeded.briefRevisionId}) · agent token issued`);

    const rest = {
      base,
      // GET /rooms/:id answers with the full RoomSnapshot, proposals included.
      readProposals: async () => {
        const body = (await call(base, "GET", `/rooms/${seeded.roomId}`, undefined, seeded.ownerToken)) as {
          proposals?: Array<{ id: string; status: string; author: { kind: string } }>;
        };
        return body.proposals ?? [];
      },
    };

    // ---- stdio ------------------------------------------------------------
    const stdio = await connectStdio(seeded, base);
    const stdioCrossRoom = await connectStdio(
      { ...seeded, agentToken: seeded.otherRoomToken },
      base,
    );
    const stdioReadOnly = await connectStdio({ ...seeded, agentToken: seeded.readOnlyToken }, base);
    try {
      await journey("stdio adapter (dist/src/bin/stdio.js)", stdio, seeded, rest, {
        crossRoom: stdioCrossRoom,
        readOnly: stdioReadOnly,
      });
    } finally {
      await stdio.close();
      await stdioCrossRoom.close();
      await stdioReadOnly.close();
    }

    // ---- Streamable HTTP --------------------------------------------------
    const http = await connectHttp(seeded, base);
    const httpPort = http.port;
    const httpCrossRoom = await connectHttpAs(seeded.otherRoomToken, httpPort);
    const httpReadOnly = await connectHttpAs(seeded.readOnlyToken, httpPort);
    try {
      await journey("Streamable HTTP adapter (dist/src/bin/http.js)", http.client, seeded, rest, {
        crossRoom: httpCrossRoom,
        readOnly: httpReadOnly,
      });

      const outsider = await fetch(`http://127.0.0.1:${httpPort}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      check(
        outsider.status === 401 && (outsider.headers.get("www-authenticate") ?? "").includes("Bearer"),
        "an outsider without a token gets 401 + WWW-Authenticate",
        String(outsider.status),
      );
    } finally {
      await httpCrossRoom.close();
      await httpReadOnly.close();
      await http.stop();
    }
  } finally {
    server.kill("SIGTERM");
  }

  log("");
  log(failures === 0 ? "JOURNEY OK — every L08 assertion passed on both transports" : `JOURNEY FAILED — ${failures} assertion(s)`);
  mkdirSync(dirname(RECEIPT), { recursive: true });
  writeFileSync(RECEIPT, `${lines.join("\n")}\n`, "utf8");
  log(`receipt: apps/mcp-server/receipts/l08-agent-journey.txt`);
  if (failures > 0) process.exitCode = 1;
}

await main();
