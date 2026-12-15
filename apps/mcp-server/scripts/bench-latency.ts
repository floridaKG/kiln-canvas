/**
 * L14 — measured latency and reliability bench.
 *
 * A repeatable measurement, run identically before and after any change:
 *
 *   1. sync round-trip   — a `client.moveCard` intent sent over the room socket,
 *                          timed until the `server.cardDelta` carrying that move
 *                          arrives back. That is the number the product feels.
 *   2. MCP read latency  — `read_room` / `read_object` over BOTH shipped
 *                          transports (stdio child, Streamable HTTP child), timed
 *                          from call to envelope.
 *   3. reliability       — N sequential calls per transport, counting failures.
 *
 * The environment is pinned in the receipt: same machine, same build, warm-up
 * discarded, N stated. Nothing here is a score; every number is a measured
 * duration from this process.
 *
 *   pnpm --filter @kiln/mcp-server bench [-- --n=200] [-- --label=baseline]
 */

import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReadRoomOutput } from "@kiln/protocol";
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
const DB_PATH = join(PACKAGE_ROOT, ".tmp", `l14-${process.pid}-${Date.now()}.sqlite`);
const RESULTS = join(PACKAGE_ROOT, "receipts", "l14-bench-results.jsonl");

const arg = (name: string, fallback: string): string => {
  const hit = process.argv.find((entry) => entry.startsWith(`--${name}=`));
  return hit === undefined ? fallback : hit.slice(name.length + 3);
};

const N = Number(arg("n", "200"));
const WARMUP = Number(arg("warmup", "20"));
const LABEL = arg("label", "run");
const CARDS = Number(arg("cards", "40"));

function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.floor(fraction * sorted.length));
  return sorted[index] ?? Number.NaN;
}

function stats(values: number[]): { n: number; p50: number; p95: number; min: number; max: number } {
  return {
    n: values.length,
    p50: Number(percentile(values, 0.5).toFixed(2)),
    p95: Number(percentile(values, 0.95).toFixed(2)),
    min: Number(Math.min(...values).toFixed(2)),
    max: Number(Math.max(...values).toFixed(2)),
  };
}

async function waitFor(proc: ChildProcess, pattern: RegExp, timeoutMs = 30_000): Promise<RegExpMatchArray> {
  return await new Promise<RegExpMatchArray>((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out waiting for ${String(pattern)}: ${buffer.slice(-400)}`));
    }, timeoutMs);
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
      reject(new Error(`process exited (${String(code)}): ${buffer.slice(-400)}`));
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

interface Fixture {
  roomId: string;
  ownerToken: string;
  briefId: string;
  cardIds: string[];
  agentToken: string;
  sponsorId: string;
  agentSessionId: string;
}

async function fixture(base: string): Promise<Fixture> {
  const created = (await call(base, "POST", "/rooms", {
    name: "L14 bench room",
    owner: { displayName: "Ada Lovelace", color: "#3b82f6", badge: "ada-1" },
  })) as { room: { id: string }; sponsor: { id: string }; token: string };

  const brief = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/cards`,
    {
      content: {
        type: "brief",
        title: "Bench brief",
        bodyMarkdown: "A room with enough cards that a read is not free.",
        goals: [],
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

  const cardIds: string[] = [];
  for (let index = 0; index < CARDS; index += 1) {
    const card = (await call(
      base,
      "POST",
      `/rooms/${created.room.id}/cards`,
      {
        content: {
          type: "tasks",
          title: `Bench tasks ${index}`,
          rows: [
            {
              id: "itm_task0001",
              title: `row ${index}`,
              owner: null,
              status: "todo",
              acceptanceCriteria: [],
            },
          ],
        },
        x: 40 + (index % 8) * 240,
        y: 320 + Math.floor(index / 8) * 200,
        width: 220,
        height: 160,
        zIndex: 2 + index,
      },
      created.token,
    )) as { id: string };
    cardIds.push(card.id);
  }

  const agent = (await call(
    base,
    "POST",
    `/rooms/${created.room.id}/tokens`,
    {
      agentLabel: "l14-bench",
      scopes: ["room:read", "object:read", "object:write", "revision:propose"],
      ttlSeconds: 3600,
    },
    created.token,
  )) as { token: string; agentSession: { id: string } };

  return {
    roomId: created.room.id,
    ownerToken: created.token,
    briefId: brief.id,
    cardIds,
    agentToken: agent.token,
    sponsorId: created.sponsor.id,
    agentSessionId: agent.agentSession.id,
  };
}

interface Frame {
  type: string;
  seq?: number;
  /** A move arrives as `{op:"move", objectId, x, y, zIndex}`, a create as `{op:"upsert", card}`. */
  delta?: {
    op?: string;
    objectId?: string;
    x?: number;
    y?: number;
    card?: { id?: string; x?: number; y?: number };
  };
}

/** Sends `client.moveCard` and times the delta that carries it back. */
async function syncRoundTrip(url: string, objectId: string, iterations: number): Promise<number[]> {
  const socket = new WebSocket(url);
  const inbox: Frame[] = [];
  interface Waiter {
    predicate: (frame: Frame) => boolean;
    resolve: (frame: Frame) => void;
    timer: NodeJS.Timeout;
  }
  const waiters: Waiter[] = [];

  socket.addEventListener("message", (event) => {
    let frame: Frame;
    try {
      frame = JSON.parse(String(event.data)) as Frame;
    } catch {
      return;
    }
    const index = waiters.findIndex((waiter) => waiter.predicate(frame));
    if (index === -1) {
      inbox.push(frame);
      return;
    }
    const [waiter] = waiters.splice(index, 1);
    clearTimeout(waiter!.timer);
    waiter!.resolve(frame);
  });

  const next = (predicate: (frame: Frame) => boolean): Promise<Frame> =>
    new Promise<Frame>((resolve, reject) => {
      const buffered = inbox.findIndex(predicate);
      if (buffered !== -1) {
        resolve(inbox.splice(buffered, 1)[0]!);
        return;
      }
      const waiter: Waiter = {
        predicate,
        resolve,
        timer: setTimeout(() => {
          const at = waiters.indexOf(waiter);
          if (at !== -1) waiters.splice(at, 1);
          reject(new Error("socket frame timed out"));
        }, 5_000),
      };
      waiters.push(waiter);
    });

  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("socket failed")), { once: true });
  });
  await next((frame) => frame.type === "server.snapshot");

  const samples: number[] = [];
  for (let index = 0; index < iterations; index += 1) {
    const x = 100 + (index % 40) * 4;
    const y = 120 + (index % 17) * 3;
    const started = performance.now();
    socket.send(JSON.stringify({ type: "client.moveCard", objectId, x, y, zIndex: 3 }));
    await next(
      (frame) =>
        frame.type === "server.cardDelta" &&
        frame.delta?.op === "move" &&
        frame.delta.objectId === objectId &&
        frame.delta.x === x &&
        frame.delta.y === y,
    );
    samples.push(performance.now() - started);
  }
  socket.close();
  return samples;
}

async function toolSamples(
  client: Client,
  roomId: string,
  briefId: string,
  iterations: number,
): Promise<{ readRoom: number[]; readObject: number[]; failures: number }> {
  const readRoom: number[] = [];
  const readObject: number[] = [];
  let failures = 0;
  for (let index = 0; index < iterations; index += 1) {
    try {
      const started = performance.now();
      await client.callTool({ name: "read_room", arguments: { roomId } });
      readRoom.push(performance.now() - started);

      const objectStart = performance.now();
      await client.callTool({ name: "read_object", arguments: { objectId: briefId } });
      readObject.push(performance.now() - objectStart);
    } catch {
      failures += 1;
    }
  }
  return { readRoom, readObject, failures };
}

async function main(): Promise<void> {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const server = spawn(process.execPath, [SERVER_MAIN], {
    cwd: REPO_ROOT,
    env: { ...process.env, PORT: "0", HOST: "127.0.0.1", KILN_DB: DB_PATH },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const result: Record<string, unknown> = {
    label: LABEL,
    when: new Date().toISOString(),
    node: process.version,
    n: N,
    warmup: WARMUP,
    cards: CARDS,
  };

  let stdio: { client: Client; child: ChildProcess } | undefined;
  let http: { client: Client; child: ChildProcess; port: string } | undefined;

  try {
    const base = (await waitFor(server, /room authority on (http:\/\/[^\s]+)/))[1]!;
    const seeded = await fixture(base);
    result["room"] = `${seeded.cardIds.length + 1} cards`;

    // 0. the authority's own cost for the same room, measured from this process,
    // so the adapter's share of a call can be subtracted rather than guessed.
    const restBench = async (fn: () => Promise<unknown>, iterations = 100): Promise<number[]> => {
      for (let index = 0; index < 10; index += 1) await fn();
      const samples: number[] = [];
      for (let index = 0; index < iterations; index += 1) {
        const started = performance.now();
        await fn();
        samples.push(performance.now() - started);
      }
      return samples;
    };
    const getRoom = await restBench(() =>
      call(base, "GET", `/rooms/${seeded.roomId}`, undefined, seeded.ownerToken),
    );
    const toolHandler = await restBench(() =>
      call(
        base,
        "POST",
        `/api/rooms/${seeded.roomId}/mcp/tools/read_room`,
        { input: { roomId: seeded.roomId }, actor: { kind: "agent", sponsorId: seeded.sponsorId, agentSessionId: seeded.agentSessionId } },
        seeded.agentToken,
      ),
    );
    const introspect = await restBench(() =>
      call(base, "POST", "/api/tokens/introspect", undefined, seeded.agentToken),
    );
    result["authority"] = {
      getRoom: stats(getRoom),
      toolHandler: stats(toolHandler),
      introspect: stats(introspect),
    };

    // 1. sync round-trip over the room socket.
    const socketUrl = `${base.replace(/^http/, "ws")}/rooms/${seeded.roomId}/ws?token=${seeded.ownerToken}`;
    const syncWarm = await syncRoundTrip(socketUrl, seeded.cardIds[0]!, WARMUP);
    const sync = await syncRoundTrip(socketUrl, seeded.cardIds[0]!, N);
    result["sync"] = { ...stats(sync), warmupP50: Number(percentile(syncWarm, 0.5).toFixed(2)) };

    // 2. MCP read latency, stdio.
    const stdioTransport = new StdioClientTransport({
      command: process.execPath,
      args: [STDIO_BIN],
      cwd: PACKAGE_ROOT,
      stderr: "pipe",
      env: { ...process.env, KILN_SERVER_URL: base, KILN_MCP_TOKEN: seeded.agentToken, KILN_MCP_TOKEN_VERIFY: "introspect" },
    });
    const stdioClient = new Client({ name: "l14-bench-stdio", version: "0.0.0" }, { capabilities: {} });
    await stdioClient.connect(stdioTransport);
    stdio = {
      client: stdioClient,
      child: (stdioTransport as unknown as { _process: ChildProcess })._process,
    };
    await toolSamples(stdioClient, seeded.roomId, seeded.briefId, WARMUP);
    const stdioReads = await toolSamples(stdioClient, seeded.roomId, seeded.briefId, N);
    result["stdio"] = {
      readRoom: stats(stdioReads.readRoom),
      readObject: stats(stdioReads.readObject),
      failures: stdioReads.failures,
    };

    // 2b. Where the adapter's milliseconds go: take one real read_room envelope
    // and measure the three things the adapter does to it (parse, validate,
    // re-serialise). This is what separates "our code" from "the transport".
    const sample = await stdioClient.callTool({ name: "read_room", arguments: { roomId: seeded.roomId } });
    const envelopeText = (sample.content as Array<{ type: string; text?: string }>)[0]?.text ?? "{}";
    const parsedEnvelope = JSON.parse(envelopeText) as { output: unknown };
    const outputText = JSON.stringify(parsedEnvelope.output);
    const timed = (fn: () => void, iterations = 300): number[] => {
      for (let index = 0; index < 30; index += 1) fn();
      const samples: number[] = [];
      for (let index = 0; index < iterations; index += 1) {
        const started = performance.now();
        fn();
        samples.push(performance.now() - started);
      }
      return samples;
    };
    result["breakdown"] = {
      envelopeBytes: envelopeText.length,
      jsonParse: stats(timed(() => JSON.parse(outputText))),
      zodValidate: stats(timed(() => ReadRoomOutput.safeParse(JSON.parse(outputText)))),
      jsonStringify: stats(timed(() => JSON.stringify(parsedEnvelope.output))),
    };

    // 3. MCP read latency, Streamable HTTP.
    const httpChild = spawn(process.execPath, [HTTP_BIN], {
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
    const port = (await waitFor(httpChild, /http:\/\/127\.0\.0\.1:(\d+)\/mcp/))[1]!;
    const httpClient = new Client({ name: "l14-bench-http", version: "0.0.0" }, { capabilities: {} });
    await httpClient.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${seeded.agentToken}` } },
      }),
    );
    http = { client: httpClient, child: httpChild, port };
    await toolSamples(httpClient, seeded.roomId, seeded.briefId, WARMUP);
    const httpReads = await toolSamples(httpClient, seeded.roomId, seeded.briefId, N);
    result["http"] = {
      readRoom: stats(httpReads.readRoom),
      readObject: stats(httpReads.readObject),
      failures: httpReads.failures,
    };
  } finally {
    await stdio?.client.close().catch(() => undefined);
    await http?.client.close().catch(() => undefined);
    http?.child.kill("SIGTERM");
    server.kill("SIGTERM");
  }

  mkdirSync(dirname(RESULTS), { recursive: true });
  appendFileSync(RESULTS, `${JSON.stringify(result)}\n`, "utf8");
  const table = [
    `label ${LABEL} · n=${N} (warm-up ${WARMUP} discarded) · ${String(result["room"])} · node ${process.version}`,
    `  sync round-trip      p50 ${(result["sync"] as { p50: number }).p50}ms  p95 ${(result["sync"] as { p95: number }).p95}ms`,
    `  stdio read_room      p50 ${(result["stdio"] as { readRoom: { p50: number } }).readRoom.p50}ms  p95 ${(result["stdio"] as { readRoom: { p95: number } }).readRoom.p95}ms`,
    `  stdio read_object    p50 ${(result["stdio"] as { readObject: { p50: number } }).readObject.p50}ms  p95 ${(result["stdio"] as { readObject: { p95: number } }).readObject.p95}ms`,
    `  http  read_room      p50 ${(result["http"] as { readRoom: { p50: number } }).readRoom.p50}ms  p95 ${(result["http"] as { readRoom: { p95: number } }).readRoom.p95}ms`,
    `  http  read_object    p50 ${(result["http"] as { readObject: { p50: number } }).readObject.p50}ms  p95 ${(result["http"] as { readObject: { p95: number } }).readObject.p95}ms`,
    `  failures             stdio ${(result["stdio"] as { failures: number }).failures} / http ${(result["http"] as { failures: number }).failures} of ${N}`,
    `  authority            GET /rooms/:id ${(result["authority"] as { getRoom: { p50: number } }).getRoom.p50}ms · ` +
      `tool handler ${(result["authority"] as { toolHandler: { p50: number } }).toolHandler.p50}ms · ` +
      `introspect ${(result["authority"] as { introspect: { p50: number } }).introspect.p50}ms`,
    `  of one call          envelope ${(result["breakdown"] as { envelopeBytes: number }).envelopeBytes}B · ` +
      `json.parse ${(result["breakdown"] as { jsonParse: { p50: number } }).jsonParse.p50}ms · ` +
      `zod ${(result["breakdown"] as { zodValidate: { p50: number } }).zodValidate.p50}ms · ` +
      `stringify ${(result["breakdown"] as { jsonStringify: { p50: number } }).jsonStringify.p50}ms`,
  ].join("\n");
  process.stdout.write(`${table}\n`);
  writeFileSync(join(PACKAGE_ROOT, "receipts", `l14-${LABEL}.txt`), `${table}\n`, "utf8");
}

await main();
