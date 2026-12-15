#!/usr/bin/env node
/**
 * Standalone Streamable HTTP bin: `kiln-mcp-http`.
 *
 * Hosts may instead mount `createStreamableHttpHandler` inside their own server
 * (decision D3). This bin is the "run it on its own" path, e.g. for a prover or a
 * local demo.
 */

import { createServer } from "node:http";
import { createTokenVerifier } from "../auth/verifier.js";
import { loadConfig } from "../config.js";
import { HttpRoomClient } from "../kiln/client.js";
import { createStreamableHttpHandler } from "../mount.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const handler = createStreamableHttpHandler({
    roomClient: new HttpRoomClient({ baseUrl: config.serverUrl, timeoutMs: config.requestTimeoutMs }),
    verifier: createTokenVerifier(config),
    path: config.http.path,
  });

  const server = createServer((req, res) => {
    // A liveness probe the process can answer without a token. It reveals only
    // that the adapter is up, never whether a room or token exists.
    if (req.method === "GET" && (req.url === "/healthz" || req.url === "/healthz/")) {
      const body = JSON.stringify({ ok: true, service: "kiln-mcp-server" });
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }
    void handler(req, res);
  });
  await new Promise<void>((resolve) => {
    server.listen(config.http.port, config.http.host, resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : config.http.port;
  process.stderr.write(
    `kiln-mcp-server: streamable http on http://${config.http.host}:${port}${config.http.path} ` +
      `(room server ${config.serverUrl})\n`,
  );
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`kiln-mcp-server: fatal: ${message}\n`);
  process.exitCode = 1;
});
