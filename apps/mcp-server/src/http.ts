/**
 * Back-compat wrapper: a `node:http` server with the MCP handler mounted at
 * `config.http.path`.
 *
 * The handler itself lives in `mount.ts`; this module only wires configuration
 * and the HTTP room client to it, so there is exactly one implementation of the
 * request pipeline. Prefer `createStreamableHttpHandler` when embedding.
 */

import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { HmacTokenVerifier } from "./auth/token.js";
import type { Config } from "./config.js";
import { HttpRoomClient } from "./kiln/client.js";
import { createStreamableHttpHandler } from "./mount.js";

export function createHttpServer(config: Config, server: Server): Server {
  const handler = createStreamableHttpHandler({
    roomClient: new HttpRoomClient({ baseUrl: config.serverUrl, timeoutMs: config.requestTimeoutMs }),
    verifier: new HmacTokenVerifier({ secret: config.tokenSecret }),
    path: config.http.path,
  });

  server.on("request", (req: IncomingMessage, res: ServerResponse) => {
    void handler(req, res);
  });

  return server;
}
