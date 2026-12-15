#!/usr/bin/env node
/**
 * stdio bin: `kiln-mcp`.
 *
 * stdout is the JSON-RPC channel: nothing but protocol frames may be written
 * there. All diagnostics go to stderr.
 *
 * The sponsor token comes from the environment (KILN_MCP_TOKEN or
 * KILN_MCP_AUTHORIZATION), never from argv — argv is visible in `ps`.
 */

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { tokenFromEnv } from "../auth/token.js";
import { createTokenVerifier } from "../auth/verifier.js";
import { loadConfig } from "../config.js";
import { HttpRoomClient } from "../kiln/client.js";
import { createKilnServer } from "../server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const client = new HttpRoomClient({
    baseUrl: config.serverUrl,
    timeoutMs: config.requestTimeoutMs,
  });
  const verifier = createTokenVerifier(config);
  const server = createKilnServer({ client, verifier, token: () => tokenFromEnv() });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`kiln-mcp-server: stdio ready (room server ${config.serverUrl})\n`);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`kiln-mcp-server: fatal: ${message}\n`);
  process.exitCode = 1;
});
