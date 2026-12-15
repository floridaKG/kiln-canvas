/**
 * DEVELOPMENT token minting.
 *
 * Production tokens are issued by the Room authority server (`apps/server`).
 * This module exists so tests, the E2E harness and a local demo can mint a
 * sponsor-bound token without that server. It is never wired into a request path.
 */

import { createHmac } from "node:crypto";
import type { Scope } from "@kiln/protocol";
import { TOKEN_PREFIX, signPayload } from "./token.js";

export interface MintDevTokenInput {
  /** Branded sponsor id, e.g. `spn_ada1`. */
  sponsorId: string;
  /** Branded room id, e.g. `room_alpha1`. */
  roomId: string;
  scopes: readonly Scope[];
  secret: string | Buffer;
  /** Seconds until expiry. Negative mints an already-expired token. */
  ttlSeconds?: number;
  /** Override "now" (epoch ms) for deterministic tests. */
  nowMs?: number;
  /** Branded token id, e.g. `tok_abc123`. */
  tokenId?: string;
}

export function mintDevToken(input: MintDevTokenInput): string {
  const nowMs = input.nowMs ?? Date.now();
  const ttlMs = (input.ttlSeconds ?? 3600) * 1000;
  const payload = {
    v: 1,
    sub: input.sponsorId,
    room: input.roomId,
    scope: [...input.scopes],
    iat: new Date(nowMs).toISOString(),
    exp: new Date(nowMs + ttlMs).toISOString(),
    jti: input.tokenId ?? `tok_${hash(`${input.sponsorId}:${input.roomId}:${nowMs}`)}`,
  };
  const segment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${TOKEN_PREFIX}.${segment}.${signPayload(segment, input.secret)}`;
}

function hash(value: string): string {
  return createHmac("sha256", "kiln-dev-token-id").update(value).digest("hex").slice(0, 12);
}
