/**
 * DEVELOPMENT token minting.
 *
 * Production tokens are issued by the Room authority server (`apps/server`,
 * L04). This module exists so tests, the E2E harness and a local demo can mint
 * a sponsor-bound token without that server. It is never wired into a
 * request path and must not be used to authenticate real traffic.
 */

import { createHmac } from "node:crypto";
import { TOKEN_PREFIX, signPayload } from "./token.js";
import type { KilnScope } from "./claims.js";

export interface MintDevTokenInput {
  sponsorId: string;
  roomId: string;
  scopes: readonly KilnScope[];
  secret: string | Buffer;
  /** Seconds until expiry. Negative mints an already-expired token. */
  ttlSeconds?: number;
  /** Override "now" (unix seconds) for deterministic tests. */
  now?: number;
  tokenId?: string;
}

export function mintDevToken(input: MintDevTokenInput): string {
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const ttl = input.ttlSeconds ?? 3600;
  const payload = {
    v: 1,
    sub: input.sponsorId,
    room: input.roomId,
    scope: [...input.scopes],
    iat: now,
    exp: now + ttl,
    jti: input.tokenId ?? `tok_${Math.abs(hash(`${input.sponsorId}:${input.roomId}:${now}`)).toString(36)}`,
  };
  const segment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = signPayload(segment, input.secret);
  return `${TOKEN_PREFIX}.${segment}.${signature}`;
}

function hash(value: string): number {
  return createHmac("sha256", "kiln-dev-token-id").update(value).digest().readInt32BE(0);
}
