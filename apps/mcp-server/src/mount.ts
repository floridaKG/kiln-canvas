/**
 * Mountable Streamable HTTP handler (decision D3).
 *
 * `apps/server` owns the HTTP surface and the store; this package owns the MCP
 * tool definitions, validation and token authorization. The handler below is the
 * seam between them: the host mounts it at any path and injects a store-backed
 * `RoomClient`, so tool logic exists exactly once.
 *
 * Guarantees, all enforced here rather than by the host:
 *   - the bearer token is verified before the body is read;
 *   - a missing or invalid token is `401` with `WWW-Authenticate`;
 *   - JSON-RPC errors are `application/json`;
 *   - one MCP server + transport per request, so no request can observe another
 *     sponsor's session state.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { extractBearerToken, type TokenVerifier } from "./auth/token.js";
import { toMcpError } from "./errors.js";
import type { RoomClient } from "./kiln/client.js";
import { createKilnServer } from "./server.js";

/** A Node request handler the host server can mount at any path. */
export type McpHttpHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export interface StreamableHttpHandlerOptions {
  /** Store-backed client supplied by the host (decision D3). */
  roomClient: RoomClient;
  verifier: TokenVerifier;
  /** Only this path is served; anything else gets `404`. Default `/mcp`. */
  path?: string;
  /** Overrides the derived `ags_…` agent session id. */
  agentSessionId?: string;
  /** Hard cap on a request body. Default 1 MiB. */
  maxBodyBytes?: number;
}

const DEFAULT_PATH = "/mcp";
const DEFAULT_MAX_BODY_BYTES = 1_048_576;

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

async function readBody(req: IncomingMessage, maxBodyBytes: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > maxBodyBytes) {
      throw new Error(`request body exceeds ${maxBodyBytes} bytes`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Matches the request path against the mounted path, ignoring a trailing slash. */
function normalizePath(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

export function createStreamableHttpHandler(options: StreamableHttpHandlerOptions): McpHttpHandler {
  const path = normalizePath(options.path ?? DEFAULT_PATH);
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const { roomClient, verifier, agentSessionId } = options;

  return async function handleMcpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (normalizePath(url.pathname) !== path) {
      sendJsonRpcError(res, 404, -32601, `Unknown endpoint ${url.pathname}`);
      return;
    }
    if (req.method !== "POST") {
      // Stateless server: no SSE stream to resume, no session to delete.
      res.writeHead(405, { allow: "POST", "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }));
      return;
    }

    // Authorization before body: an unauthenticated caller never gets to send
    // a large body, and never reaches the tool registry.
    const rawToken = extractBearerToken(req.headers.authorization ?? null);
    try {
      await verifier.verify(rawToken);
    } catch (error) {
      sendJsonRpcError(res, 401, -32001, toMcpError(error).message);
      return;
    }

    let parsedBody: unknown;
    try {
      const text = await readBody(req, maxBodyBytes);
      parsedBody = text.length === 0 ? undefined : JSON.parse(text);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJsonRpcError(res, 400, -32700, `Parse error: ${message}`);
      return;
    }

    const mcpServer = createKilnServer({
      client: roomClient,
      verifier,
      token: () => rawToken,
      ...(agentSessionId === undefined ? {} : { agentSessionId }),
    });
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
  };
}
