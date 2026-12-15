/**
 * Picks the token verifier a deployment needs.
 *
 * Production tokens from `apps/server` are opaque hashed secrets, so the adapter
 * asks the authority (`introspect`). Locally signed `kiln_v1.…` tokens are a
 * development affordance and are only used when a secret is configured.
 */

import type { Config } from "../config.js";
import { RemoteTokenVerifier } from "./remote.js";
import { HmacTokenVerifier, type TokenVerifier } from "./token.js";

export function createTokenVerifier(config: Config): TokenVerifier {
  if (config.tokenVerification === "hmac") {
    if (config.tokenSecret === null) {
      throw new Error("hmac token verification requires KILN_MCP_TOKEN_SECRET");
    }
    return new HmacTokenVerifier({ secret: config.tokenSecret });
  }
  return new RemoteTokenVerifier({
    serverUrl: config.serverUrl,
    timeoutMs: config.requestTimeoutMs,
  });
}
