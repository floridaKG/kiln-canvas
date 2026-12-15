#!/usr/bin/env node
/**
 * Streamable HTTP entry point (JSON-RPC 2.0 over POST).
 *
 * Stateless mode: every POST is an independent MCP request carrying its own
 * `Authorization: Bearer <kiln token>`. The token is verified before the
 * transport sees the body, so an unauthenticated caller never reaches the tool
 * registry, and each request is scoped to the room its token names.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { HmacTokenVerifier, extractBearerToken } from "./auth/token.js";
import { loadConfig, type McpServerConfig } from "./config.js";
import { toKilnError } from "./errors.js";
import { HttpRoomClient } from "./kiln/client.js";
import { createKilnServer } from "./server.js";

const MAX_BODY_BYTES = 1_048_576;

function sendJsonRpcError(res: ServerResponse, status: number, code: number, message: string): void {
  if (res.headersSent) return;
  const body = JSON.stringify({ jsonrpc: "2.0", error: { code, message }, id: null });
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
    ...(status === 401 ? { "www-authenticate": 'Bearer realm="kiln"' } : {}),
  });
  res.end(body);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      throw new Error(`request body exceeds ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createHttpServer(config: McpServerConfig, server: Server): Server {
  const verifier = new HmacTokenVerifier({ secret: config.tokenSecret });
  const client = new HttpRoomClient({ baseUrl: config.serverUrl, timeoutMs: config.requestTimeoutMs });

  server.on("request", (req: IncomingMessage, res: ServerResponse) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      if (url.pathname !== config.http.path) {
        sendJsonRpcError(res, 404, -32601, `Unknown endpoint ${url.pathname}`);
        return;
      }
      if (req.method !== "POST") {
        // Stateless server: no SSE stream to resume, no session to delete.
        res.writeHead(405, { allow: "POST", "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }));
        return;
      }

      const rawToken = extractBearerToken(req.headers.authorization ?? null);
      try {
        await verifier.verify(rawToken);
      } catch (error) {
        const envelope = toKilnError(error).toEnvelope();
        sendJsonRpcError(res, 401, -32001, envelope.message);
        return;
      }

      let parsedBody: unknown;
      try {
        const text = await readBody(req);
        parsedBody = text.length === 0 ? undefined : JSON.parse(text);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sendJsonRpcError(res, 400, -32700, `Parse error: ${message}`);
        return;
      }

      // One server+transport per request: stateless, no cross-request state and
      // no way for one sponsor's session to observe another's.
      const mcpServer = createKilnServer({ client, verifier, token: () => rawToken });
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => {
        void transport.close();
        void mcpServer.close();
      });
      try {
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, parsedBody);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!res.headersSent) sendJsonRpcError(res, 500, -32603, message);
      }
    })();
  });

  return server;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const server = createHttpServer(config, createServer());
  await new Promise<void>((resolve) => {
    server.listen(config.http.port, config.http.host, resolve);
  });
  process.stderr.write(
    `kiln-mcp-server: streamable http on http://${config.http.host}:${config.http.port}${config.http.path} ` +
      `(room server ${config.serverUrl})\n`,
  );
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (invokedDirectly) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`kiln-mcp-server: fatal: ${message}\n`);
    process.exitCode = 1;
  });
}
