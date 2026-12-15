/**
 * L10 (W2 risk gate) — two real external MCP sessions on one Brief, one killed.
 *
 * The gate: two independent MCP sessions, each a separate process on a different
 * transport with its own sponsor-bound token, act on the **same** Brief at the
 * same time. One is killed mid-flight. The survivor keeps working, the room's
 * authoritative state is intact, and a reconnect receives a snapshot containing
 * everything the survivor did.
 *
 * Both entry points are real:
 *
 *   session A  dist/src/bin/stdio.js        (child process, stdin/stdout)
 *   session B  dist/src/bin/http.js         (child process, Streamable HTTP)
 *
 * Nothing is shared between them but the room: every cross-session claim below is
 * read back through a tool call, never through a variable.
 *
 * One honest substitution, because the agent surface has no comment tool: the
 * brief asks for "one proposes a revision, the other pins a comment". Agents may
 * not pin comments (comments are a human channel), so the second session's action
 * on the same Brief is its own proposal plus a placement, and each session reads
 * the other's work back with read_room / read_object.
 *
 *   pnpm --filter @kiln/mcp-server prove:risk
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const HERE = dirname(fileURLToPath(import.meta.url));

function findRepoRoot(start: string): string {
  let current = start;
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(join(current, "apps", "server", "src", "main.ts"))) return current;
    current = dirname(current);
  }
  throw new Error(`could not find the repository root from ${start}`);
}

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
const DB_PATH = join(PACKAGE_ROOT, ".tmp", `l10-${process.pid}-${Date.now()}.sqlite`);
const RECEIPT = join(PACKAGE_ROOT, "receipts", "l10-two-session-risk.txt");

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

const started = Date.now();
function since(): string {
  return `${Date.now() - started}ms`;
}

async function waitForPort(proc: ChildProcess, pattern: RegExp, timeoutMs = 30_000): Promise<RegExpMatchArray> {
  return await new Promise<RegExpMatchArray>((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for ${String(pattern)}; saw: ${buffer.slice(-400)}`));
    }, timeoutMs);
    // The adapter announces its URL on stderr, the authority on stdout: scan
    // whatever arrives, from either stream.
    const scan = (): void => {
      const match = pattern.exec(buffer);
      if (match !== null) {
        cleanup();
        resolve(match);
      }
    };
    const onStdout = (chunk: Buffer): void => {
      buffer += chunk.toString();
      scan();
    };
    const onStderr = (chunk: Buffer): void => {
      buffer += chunk.toString();
      scan();
    };
    const onExit = (code: number | null): void => {
      cleanup();
      reject(new Error(`process exited (${String(code)}) before matching ${String(pattern)}: ${buffer.slice(-400)}`));
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      proc.stdout?.off("data", onStdout);
      proc.stderr?.off("data", onStderr);
      proc.off("exit", onExit);
    };
    proc.stdout?.on("data", onStdout);
    proc.stderr?.on("data", onStderr);
    proc.on("exit", onExit);
  });
}

interface Seeded {
  roomId: string;
  ownerToken: string;
  ownerSponsorId: string;
  secondSponsorId: string;
  secondHumanToken: string;
  briefId: string;
  briefRevisionId: string;
  tokenA: string;
  tokenB: string;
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

const AGENT_SCOPES = ["room:read", "object:read", "object:write", "revision:propose", "review:request"];

async function seed(base: string): Promise<Seeded> {
  const created = (await call(base, "POST", "/rooms", {
    name: "L10 risk gate room",
    owner: { displayName: "Ada Lovelace", color: "#3b82f6", badge: "ada-1" },
  })) as { room: { id: string }; sponsor: { id: string }; token: string };

  // A second human sponsor, so the two agent sessions really are two identities.
  const second = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/members`,
    { displayName: "Grace Hopper", color: "#b4522d", badge: "grace-1", role: "member" },
    created.token,
  )) as { sponsor: { id: string }; token: string };

  const brief = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/cards`,
    {
      content: {
        type: "brief",
        title: "Shared Brief",
        bodyMarkdown: "Two sessions work this Brief at once.",
        goals: [{ id: "itm_goal0001", label: "Survive a kill", done: false }],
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
  )) as { id: string };

  const history = (await call(base, "GET", `/rooms/${created.room.id}/history`, undefined, created.token)) as {
    revisions: Array<{ revisionId: string; objectId: string; seq: number }>;
  };
  const briefRevision = history.revisions
    .filter((revision) => revision.objectId === brief.id)
    .sort((left, right) => left.seq - right.seq)
    .at(-1);

  const mintA = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/tokens`,
    { agentLabel: "l10-session-a", scopes: AGENT_SCOPES, ttlSeconds: 3600 },
    created.token,
  )) as { token: string };

  const mintB = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/tokens`,
    { agentLabel: "l10-session-b", scopes: AGENT_SCOPES, ttlSeconds: 3600 },
    second.token,
  )) as { token: string };

  return {
    roomId: created.room.id,
    ownerToken: created.token,
    ownerSponsorId: created.sponsor.id,
    secondSponsorId: second.sponsor.id,
    secondHumanToken: second.token,
    briefId: brief.id,
    briefRevisionId: briefRevision?.revisionId ?? "",
    tokenA: mintA.token,
    tokenB: mintB.token,
  };
}

interface Envelope {
  ok: boolean;
  output?: Record<string, unknown>;
  error?: { code: string; message: string };
}

async function tool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Envelope & { isError: boolean; raw: string }> {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as Array<{ type: string; text?: string }> | undefined)?.find(
    (block) => block.type === "text",
  )?.text ?? "";
  const isError = result.isError === true;
  try {
    return { ...(JSON.parse(text) as Envelope), isError, raw: text };
  } catch {
    return { ok: false, error: { code: "unparsable", message: text }, isError, raw: text };
  }
}

interface StdioSession {
  client: Client;
  child: ChildProcess;
}

async function openStdio(token: string, base: string, label: string): Promise<StdioSession> {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [STDIO_BIN],
    cwd: PACKAGE_ROOT,
    stderr: "pipe",
    env: {
      ...process.env,
      KILN_UNUSED: "",
      KILN_SERVER_URL: base,
      KILN_MCP_TOKEN: token,
      KILN_MCP_TOKEN_VERIFY: "introspect",
    },
  });
  const client = new Client({ name: label, version: "0.0.0" }, { capabilities: {} });
  await client.connect(transport);
  // The SDK keeps the child behind the transport; the process is what we kill.
  const child = (transport as unknown as { _process?: ChildProcess })._process;
  if (child === undefined) throw new Error("stdio transport did not expose its child process");
  return { client, child };
}

interface HttpSession {
  client: Client;
  child: ChildProcess;
  port: string;
  stop: () => Promise<void>;
}

async function openHttp(token: string, base: string, label: string): Promise<HttpSession> {
  const child = spawn(process.execPath, [HTTP_BIN], {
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
  const match = await waitForPort(child, /http:\/\/127\.0\.0\.1:(\d+)\/mcp/);
  const port = match[1] ?? "0";
  const client = new Client({ name: label, version: "0.0.0" }, { capabilities: {} });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return {
    client,
    child,
    port,
    stop: async () => {
      await client.close().catch(() => undefined);
      child.kill("SIGTERM");
    },
  };
}

interface CardRow {
  id: string;
  type: string;
  createdAt: string;
}

async function snapshot(base: string, token: string, roomId: string) {
  return (await call(base, "GET", `/rooms/${roomId}`, undefined, token)) as {
    seq: number;
    cards: CardRow[];
    proposals: Array<{ id: string; objectId: string; status: string; author: { kind: string } }>;
    comments: unknown[];
    decisions: unknown[];
    revisions: Array<{ revisionId: string; objectId: string; seq: number }>;
  };
}

async function main(): Promise<void> {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  log("L10 risk gate — two real external MCP sessions on one Brief, one killed mid-flight");
  log(`node ${process.version} · server apps/server/src/main.ts`);

  const server = spawn(process.execPath, [SERVER_MAIN], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", KILN_DB: DB_PATH },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let sessionA: StdioSession | undefined;
  let sessionB: HttpSession | undefined;
  let reconnectA: StdioSession | undefined;
  let reconnectB: HttpSession | undefined;

  try {
    const match = await waitForPort(server, /room authority on (http:\/\/[^\s]+)/);
    const base = match[1]!;
    log(`room authority: ${base}`);

    const seeded = await seed(base);
    log(
      `room ${seeded.roomId} · brief ${seeded.briefId} (rev ${seeded.briefRevisionId}) · ` +
        `two sponsors, two agent tokens`,
    );

    // A realtime observer: presence is a socket concept, so it is the only way to
    // prove no phantom session is left behind by the kill.
    const frames: Array<{ type: string; change?: string; delta?: { card?: { id: string } } }> = [];
    const socketUrl = `${base.replace(/^http/, "ws")}/rooms/${seeded.roomId}/ws?token=${seeded.ownerToken}`;
    const observer = new WebSocket(socketUrl);
    observer.addEventListener("message", (event) => {
      try {
        frames.push(JSON.parse(String(event.data)) as (typeof frames)[number]);
      } catch {
        // ignore non-JSON frames
      }
    });
    await new Promise<void>((resolve, reject) => {
      observer.addEventListener("open", () => resolve(), { once: true });
      observer.addEventListener("error", () => reject(new Error("observer socket failed")), { once: true });
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const presenceJoins = frames.filter((frame) => frame.type === "server.presence" && frame.change === "join");
    check(
      presenceJoins.length === 1 && frames.some((frame) => frame.type === "server.snapshot"),
      "the observer socket is live and sees the room snapshot",
      `${presenceJoins.length} presence join(s), ${frames.length} frame(s)`,
    );

    // ---- two sessions, two transports, two sponsors -----------------------
    const openStart = Date.now();
    sessionA = await openStdio(seeded.tokenA, base, "l10-stdio-a");
    sessionB = await openHttp(seeded.tokenB, base, "l10-http-b");
    const openMs = Date.now() - openStart;
    check(true, "session A (stdio process) and session B (Streamable HTTP) are connected", `${openMs}ms`);

    const toolsA = await sessionA.client.listTools();
    const toolsB = await sessionB.client.listTools();
    check(
      toolsA.tools.length === 8 && toolsB.tools.length === 8,
      "both sessions expose the same eight protocol tools",
      `A ${toolsA.tools.length} / B ${toolsB.tools.length}`,
    );

    // ---- both act on the same Brief ---------------------------------------
    const placeA = await tool(sessionA.client, "place_card_beside", {
      roomId: seeded.roomId,
      besideObjectId: seeded.briefId,
      type: "tasks",
      offset: { x: 24, y: 0 },
    });
    const cardX = (placeA.output?.["card"] as { id?: string } | undefined)?.id ?? "";
    check(placeA.ok && cardX.startsWith("obj_"), "session A places a card beside the Brief", cardX);

    // B learns about A's card only by asking the room.
    const bSeesX = await tool(sessionB.client, "read_room", { roomId: seeded.roomId });
    const bCards = (bSeesX.output?.["cards"] as Array<{ id: string }> | undefined) ?? [];
    check(
      bCards.some((card) => card.id === cardX) && bCards.some((card) => card.id === seeded.briefId),
      "session B sees session A's card and the shared Brief through read_room",
      `${bCards.length} card(s)`,
    );

    // Both propose against the same Brief, from its own head.
    const proposeA = await tool(sessionA.client, "propose_revision", {
      objectId: seeded.briefId,
      baseRevisionId: seeded.briefRevisionId,
      payload: {
        type: "brief",
        title: "Shared Brief (A's wording)",
        bodyMarkdown: "Session A rewrote the goal list.",
        goals: [{ id: "itm_goal0001", label: "Survive a kill", done: true }],
        constraints: [],
        openQuestions: [],
      },
    });
    const proposeB = await tool(sessionB.client, "propose_revision", {
      objectId: seeded.briefId,
      baseRevisionId: seeded.briefRevisionId,
      payload: {
        type: "brief",
        title: "Shared Brief (B's wording)",
        bodyMarkdown: "Session B rewrote the constraints.",
        goals: [{ id: "itm_goal0001", label: "Survive a kill", done: false }],
        constraints: [{ id: "itm_cons0001", label: "one writer at a time", done: false }],
        openQuestions: [],
      },
    });
    const proposalA = proposeA.output?.["proposal"] as { id?: string; author?: { kind: string } } | undefined;
    const proposalB = proposeB.output?.["proposal"] as { id?: string; author?: { kind: string } } | undefined;
    check(
      proposeA.ok && proposeB.ok && proposalA?.id !== undefined && proposalB?.id !== undefined,
      "both sessions open a proposal against the same Brief",
      `${proposalA?.id} (${proposalA?.author?.kind}) / ${proposalB?.id ?? `raw: ${proposeB.raw.slice(0, 240)}`}`,
    );

    const afterProposals = await snapshot(base, seeded.ownerToken, seeded.roomId);
    const briefHead = afterProposals.revisions
      .filter((revision) => revision.objectId === seeded.briefId)
      .sort((left, right) => right.seq - left.seq)[0];
    check(
      afterProposals.proposals.length === 2 && briefHead?.revisionId === seeded.briefRevisionId,
      "two proposals are recorded and neither moved the Brief's head",
      `${afterProposals.proposals.length} proposal(s), head ${briefHead?.revisionId}`,
    );

    // A reads the Brief back: the proposals are visible as pending, not applied.
    const aReadsBrief = await tool(sessionA.client, "read_object", { objectId: seeded.briefId });
    check(
      aReadsBrief.ok && aReadsBrief.output?.["headRevisionId"] === seeded.briefRevisionId,
      "session A reads the Brief and sees its head unchanged by B's proposal",
      `head ${String(aReadsBrief.output?.["headRevisionId"])}`,
    );

    const placeB = await tool(sessionB.client, "place_card_beside", {
      roomId: seeded.roomId,
      besideObjectId: cardX,
      type: "prototype",
      offset: { x: 24, y: 0 },
    });
    const cardY = (placeB.output?.["card"] as { id?: string } | undefined)?.id ?? "";
    const aSeesY = await tool(sessionA.client, "read_room", { roomId: seeded.roomId });
    const aCards = (aSeesY.output?.["cards"] as Array<{ id: string }> | undefined) ?? [];
    check(
      placeB.ok && cardY.startsWith("obj_") && aCards.some((card) => card.id === cardY),
      "session A sees session B's card through read_room",
      `${cardY} among ${aCards.length} card(s)`,
    );

    const before = await snapshot(base, seeded.ownerToken, seeded.roomId);
    const cardsBefore = before.cards.length;
    const seqBefore = before.seq;

    // ---- kill session A mid-flight ---------------------------------------
    // The call is in flight when the process dies: the request has been written to
    // the child's stdin and no response has been read back.
    const inflight = tool(sessionA.client, "place_card_beside", {
      roomId: seeded.roomId,
      besideObjectId: seeded.briefId,
      type: "tasks",
      offset: { x: 0, y: 260 },
    }).then(
      () => "settled",
      () => "rejected",
    );
    const killStart = Date.now();
    const exit = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      sessionA!.child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    sessionA.child.kill("SIGKILL");
    const killed = await exit;
    const inflightOutcome = await inflight;
    const killMs = Date.now() - killStart;
    check(
      killed.signal === "SIGKILL" && inflightOutcome === "rejected",
      "session A is killed mid-flight (SIGKILL) and its in-flight call dies with it",
      `${killMs}ms, signal ${String(killed.signal)}, call ${inflightOutcome}`,
    );

    // ---- the survivor keeps working --------------------------------------
    const survivorStart = Date.now();
    const survivorCall = await tool(sessionB.client, "read_room", { roomId: seeded.roomId });
    const survivorMs = Date.now() - survivorStart;
    check(
      survivorCall.ok && survivorMs < 2_000,
      "session B's next tool call succeeds after the kill",
      `${survivorMs}ms`,
    );

    const survivorWrite = await tool(sessionB.client, "place_card_beside", {
      roomId: seeded.roomId,
      besideObjectId: cardY,
      type: "brief",
      offset: { x: 0, y: 260 },
    });
    const cardZ = (survivorWrite.output?.["card"] as { id?: string } | undefined)?.id ?? "";
    check(
      survivorWrite.ok && cardZ.startsWith("obj_"),
      "session B can still write to the room after the kill",
      cardZ,
    );

    // ---- the room's authoritative state is intact ------------------------
    const after = await snapshot(base, seeded.ownerToken, seeded.roomId);
    const idsAfter = after.cards.map((card) => card.id).sort();
    const expected = [seeded.briefId, cardX, cardY, cardZ].sort();
    // The killed call either landed completely or not at all — never half a card.
    const extra = idsAfter.filter((id) => !expected.includes(id));
    check(
      extra.length <= 1 && idsAfter.length - expected.length === extra.length,
      "the room holds exactly the Brief plus the survivors' cards",
      `${idsAfter.length} card(s), ${extra.length} from the killed call: ${extra.join(", ") || "none"}`,
    );
    const everyCardHasRevision = extra.every((id) =>
      after.revisions.some((revision) => revision.objectId === id && revision.seq === 1),
    );
    check(
      everyCardHasRevision,
      "a card written by the killed call is complete (it has revision 1), never partial",
      extra.length === 0 ? "the killed call did not land" : `${extra.length} complete card(s)`,
    );
    check(
      after.seq > seqBefore && cardsBefore >= 3,
      "the room's sequence advanced only by real writes",
      `seq ${seqBefore} -> ${after.seq}`,
    );
    const headAfter = after.revisions
      .filter((revision) => revision.objectId === seeded.briefId)
      .sort((left, right) => right.seq - left.seq)[0];
    check(
      headAfter?.revisionId === seeded.briefRevisionId,
      "the Brief's head survived the kill unchanged",
      String(headAfter?.revisionId),
    );

    // ---- the dead session left no presence behind ------------------------
    // Presence is a socket concept: an MCP session holds no socket, so it never
    // appears in the presence stream and the kill cannot strand an entry.
    const presenceForSessions = frames.filter(
      (frame) => frame.type === "server.presence" && frame.change === "join" && frame !== presenceJoins[0],
    );
    check(
      presenceForSessions.length === 0,
      "neither MCP session ever held a presence entry, so the kill strands none",
      `${presenceJoins.length} presence join(s), all the observer's`,
    );
    const deltaForSurvivor = frames.filter(
      (frame) => frame.type === "server.cardDelta" && frame.delta?.card?.id === cardZ,
    );
    check(
      deltaForSurvivor.length === 1,
      "the realtime fan-out still delivers the survivor's write after the kill",
      `${deltaForSurvivor.length} delta(s) for ${cardZ}`,
    );

    // ---- aborting the HTTP session mid-flight ----------------------------
    // A local call finishes in single-digit milliseconds, so an abort "after 5ms"
    // is a coin flip. Instead the body is a stream that sends the first bytes and
    // then stalls: the request is provably mid-flight when it is aborted.
    const abortController = new AbortController();
    const stalledBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0","id":99,"method":"tools/call","params":'));
        // ... and never closes.
      },
    });
    const abortCall = fetch(`http://127.0.0.1:${sessionB.port}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${seeded.tokenB}`,
      },
      body: stalledBody,
      duplex: "half",
      signal: abortController.signal,
    } as RequestInit & { duplex: "half" }).then(
      () => "settled",
      (error: unknown) => (error instanceof Error ? error.name : "rejected"),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    abortController.abort();
    const abortOutcome = await abortCall;
    check(abortOutcome === "AbortError", "session B's in-flight HTTP request is aborted mid-call", abortOutcome);

    const adapterAlive = await fetch(`http://127.0.0.1:${sessionB.port}/healthz`);
    check(adapterAlive.ok, "the HTTP adapter process survived the aborted request", String(adapterAlive.status));

    // ---- reconnect: a new session sees everything the survivor did -------
    const reconnectStart = Date.now();
    reconnectA = await openStdio(seeded.tokenA, base, "l10-stdio-a2");
    reconnectB = await openHttp(seeded.tokenB, base, "l10-http-b2");
    const reconnectMs = Date.now() - reconnectStart;
    check(true, "two fresh sessions reconnect (the killed session's own token works)", `${reconnectMs}ms`);

    const reconnected = await tool(reconnectA.client, "read_room", { roomId: seeded.roomId });
    const reconnectedIds = ((reconnected.output?.["cards"] as Array<{ id: string }> | undefined) ?? []).map(
      (card) => card.id,
    );
    check(
      [seeded.briefId, cardX, cardY, cardZ].every((id) => reconnectedIds.includes(id)),
      "a reconnect snapshot contains the Brief and every card the survivors wrote",
      `${reconnectedIds.length} card(s)`,
    );
    const reconnectedBrief = await tool(reconnectA.client, "read_object", { objectId: seeded.briefId });
    check(
      reconnectedBrief.ok && reconnectedBrief.output?.["headRevisionId"] === seeded.briefRevisionId,
      "the reconnect sees the Brief with its pre-kill head",
      `head ${String(reconnectedBrief.output?.["headRevisionId"])}, ` +
        `${((reconnectedBrief.output?.["revisions"] as unknown[] | undefined) ?? []).length} revision(s)`,
    );
    const reconnectedHttp = await tool(reconnectB.client, "read_room", { roomId: seeded.roomId });
    check(
      reconnectedHttp.ok &&
        ((reconnectedHttp.output?.["cards"] as unknown[] | undefined) ?? []).length === reconnectedIds.length,
      "the reconnected HTTP session sees the same room state as the stdio one",
      `${((reconnectedHttp.output?.["cards"] as unknown[] | undefined) ?? []).length} card(s)`,
    );

    // ---- review request between the two sponsors -------------------------
    // The human owner lands B's proposed wording as a real revision (promotion is
    // human-only), then session A requests review pinned to exactly that revision
    // with B's sponsor as the reviewer.
    const bPayload = {
      type: "brief" as const,
      title: "Shared Brief (B's wording)",
      bodyMarkdown: "Session B rewrote the constraints.",
      goals: [{ id: "itm_goal0001", label: "Survive a kill", done: false }],
      constraints: [{ id: "itm_cons0001", label: "one writer at a time", done: false }],
      openQuestions: [],
    };
    const landed = (await call(
      base,
      "POST",
      `/rooms/${seeded.roomId}/cards/${seeded.briefId}/revisions`,
      { payload: bPayload },
      seeded.ownerToken,
    )) as { revisionId: string };
    check(landed.revisionId !== seeded.briefRevisionId, "the owner lands session B's wording as a new revision", landed.revisionId);

    const reviewRequest = await tool(reconnectA.client, "request_review", {
      objectId: seeded.briefId,
      revisionId: landed.revisionId,
      reviewerSponsorId: seeded.secondSponsorId,
    });
    const review = reviewRequest.output?.["review"] as
      | { id?: string; revisionId?: string; verdict?: string; reviewerSponsorId?: string }
      | undefined;
    check(
      reviewRequest.ok && review?.revisionId === landed.revisionId && review?.verdict === "pending",
      "session A pins a review to B's exact revision, naming B's sponsor",
      review?.id === undefined ? `raw: ${reviewRequest.raw.slice(0, 200)}` : `${review.id} @ ${review.revisionId}`,
    );

    // B's own agent records findings — an opinion, which an agent may file.
    const verdict = await call(
      base,
      "PATCH",
      `/rooms/${seeded.roomId}/reviews/${review?.id ?? ""}`,
      {
        verdict: "changes_suggested",
        findings: [{ severity: "major", message: "session B: the constraint needs an owner" }],
      },
      seeded.tokenB,
    ).catch((error: unknown) => ({ status: 0, body: String(error) }));
    const afterVerdict = (await call(
      base,
      "GET",
      `/rooms/${seeded.roomId}/history`,
      undefined,
      seeded.ownerToken,
    )) as { reviews: Array<{ id: string; verdict: string; findings: Array<{ message: string }>; decidedAt: string | null }> };
    const decided = afterVerdict.reviews.find((entry) => entry.id === review?.id);
    check(
      decided?.verdict === "changes_suggested" && decided?.decidedAt !== null && decided?.findings.length === 1,
      "session B records changes_suggested with a finding on that review",
      `${decided?.verdict} · ${decided?.findings.length ?? 0} finding(s) · decidedAt ${decided?.decidedAt === null ? "null" : "set"}`,
    );

    // But an approval is a human act: the same agent token is refused, and the
    // review keeps the findings it had.
    const approvalAttempt = await fetch(`${base}/rooms/${seeded.roomId}/reviews/${review?.id ?? ""}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${seeded.tokenB}` },
      body: JSON.stringify({ verdict: "approved", findings: [] }),
    });
    const approvalBody = (await approvalAttempt.text()).slice(0, 160);
    const afterApproval = (await call(
      base,
      "GET",
      `/rooms/${seeded.roomId}/history`,
      undefined,
      seeded.ownerToken,
    )) as { reviews: Array<{ id: string; verdict: string }> };
    const unchanged = afterApproval.reviews.find((entry) => entry.id === review?.id);
    check(
      approvalAttempt.status === 403 && unchanged?.verdict === "changes_suggested",
      "an agent approval is refused and the review keeps its findings",
      `${approvalAttempt.status} ${approvalBody}`,
    );

    // ---- export: the accepted Project Kit ---------------------------------
    // A prototype and a tasks card are accepted heads; a draft proposal against
    // the tasks card must never reach the kit.
    const prototype = (await call(
      base,
      "POST",
      `/rooms/${seeded.roomId}/cards`,
      {
        content: {
          type: "prototype",
          title: "Risk gate prototype",
          source: { html: "<main><h1>Kiln</h1></main>", css: "main{color:#111}", js: "" },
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
        x: 700,
        y: 40,
        width: 420,
        height: 320,
        zIndex: 4,
      },
      seeded.ownerToken,
    )) as { id: string };

    const tasksCard = (await call(
      base,
      "POST",
      `/rooms/${seeded.roomId}/cards`,
      {
        content: {
          type: "tasks",
          title: "Risk gate tasks",
          rows: [
            {
              id: "itm_task0001",
              title: "Survive a kill",
              owner: null,
              status: "done",
              acceptanceCriteria: [{ id: "itm_crit0001", label: "state intact", done: true }],
            },
          ],
        },
        x: 700,
        y: 400,
        width: 320,
        height: 240,
        zIndex: 5,
      },
      seeded.ownerToken,
    )) as { id: string };

    const tasksHistory = (await call(base, "GET", `/rooms/${seeded.roomId}/history`, undefined, seeded.ownerToken)) as {
      revisions: Array<{ revisionId: string; objectId: string; seq: number }>;
    };
    const tasksHead = tasksHistory.revisions
      .filter((revision) => revision.objectId === tasksCard.id)
      .sort((left, right) => right.seq - left.seq)[0];

    const draft = await tool(reconnectA.client, "propose_revision", {
      objectId: tasksCard.id,
      baseRevisionId: tasksHead?.revisionId ?? "",
      payload: {
        type: "tasks",
        title: "DRAFT — never accepted",
        rows: [
          { id: "itm_task0001", title: "DRAFT ROW", owner: null, status: "todo", acceptanceCriteria: [] },
        ],
      },
    });
    check(draft.ok, "session A leaves a draft proposal against the tasks card", draft.ok ? "open" : `raw: ${draft.raw.slice(0, 160)}`);

    const exportCall = await tool(reconnectB.client, "kiln_pull_accepted", {
      roomId: seeded.roomId,
      objectIds: [seeded.briefId, prototype.id, tasksCard.id],
    });
    const kit = exportCall.output?.["kit"] as
      | {
          specMarkdown?: string;
          prototypes?: Array<{ objectId: string; source: { html: string }; title: string }>;
          tasks?: Array<{ objectId: string; rows: Array<{ id: string; title: string }> }>;
        }
      | undefined;
    const kitText = JSON.stringify(kit ?? {});
    check(
      exportCall.ok && (kit?.specMarkdown ?? "").includes("Shared Brief"),
      "kiln_pull_accepted returns a SPEC.md built from the room's brief",
      `${(kit?.specMarkdown ?? "").length} chars`,
    );
    check(
      (kit?.prototypes ?? []).length === 1 && (kit?.prototypes?.[0]?.source.html ?? "").includes("<main>"),
      "the kit carries the accepted prototype's source",
      `${(kit?.prototypes ?? []).length} prototype(s)`,
    );
    check(
      (kit?.tasks ?? []).length === 1 && (kit?.tasks?.[0]?.rows ?? []).some((row) => row.id === "itm_task0001"),
      "the kit carries the accepted tasks rows",
      `${(kit?.tasks?.[0]?.rows ?? []).length} row(s)`,
    );
    check(
      !kitText.includes("DRAFT"),
      "the kit carries accepted revisions only — the draft never appears",
      kitText.includes("DRAFT") ? "LEAKED a draft payload" : "no draft payload",
    );

    const final = await snapshot(base, seeded.ownerToken, seeded.roomId);
    check(
      final.proposals.length === 3 && final.comments.length === 0 && final.decisions.length === 0,
      "the kill promoted and decided nothing: every proposal is still a proposal",
      `${final.proposals.length} proposal(s), ${final.comments.length} comment(s), ${final.decisions.length} decision(s)`,
    );

    observer.close();
  } finally {
    await sessionB?.stop().catch(() => undefined);
    await reconnectA?.client.close().catch(() => undefined);
    await reconnectB?.stop().catch(() => undefined);
    server.kill("SIGTERM");
  }

  log("");
  if (failures > 0) {
    log(`RISK GATE FAILED — ${failures} assertion(s) failed`);
    writeFileSync(RECEIPT, `${lines.join("\n")}\n`, "utf8");
    process.exitCode = 1;
    return;
  }
  log("RISK GATE OK — the survivor kept working, state is intact, the reconnect saw its work");
  log(`receipt: apps/mcp-server/receipts/l10-two-session-risk.txt`);
  writeFileSync(RECEIPT, `${lines.join("\n")}\n`, "utf8");
}

await main();
