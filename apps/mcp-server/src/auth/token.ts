/**
 * Local HMAC-SHA256 token verification.
 *
 * Wire format (compact, single line, URL-safe):
 *
 *   kiln_v1.<base64url(payload JSON)>.<base64url(hmac-sha256(secret, "kiln_v1." + payload))>
 *
 * This is the *development* verifier: it proves the sponsor-binding contract
 * without needing the Room authority server. When L04 lands, `apps/server`
 * issues and signs these tokens (same secret) or the MCP server swaps in a
 * remote `TokenVerifier` — tool code is unaffected either way.
 *
 * Failure modes are distinguished on purpose (`details.reason`):
 *   absent          -> missing_token
 *   bad prefix/JSON -> malformed_token
 *   sig mismatch    -> bad_signature
 *   past exp        -> expired
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { unauthorized } from "../errors.js";
import { knownScopes, type TokenClaims, type TokenVerifier } from "./claims.js";

export const TOKEN_PREFIX = "kiln_v1";

interface RawPayload {
  sub?: unknown;
  room?: unknown;
  scope?: unknown;
  iat?: unknown;
  exp?: unknown;
  jti?: unknown;
}

function b64urlDecode(segment: string): Buffer {
  return Buffer.from(segment, "base64url");
}

export function signPayload(payloadSegment: string, secret: string | Buffer): string {
  return createHmac("sha256", secret).update(`${TOKEN_PREFIX}.${payloadSegment}`).digest("base64url");
}

export interface HmacTokenVerifierOptions {
  /** Shared secret. Never logged, never echoed into an error message. */
  secret: string | Buffer;
  /** Clock injection for expiry tests. */
  now?: () => number;
}

export class HmacTokenVerifier implements TokenVerifier {
  readonly #secret: string | Buffer;
  readonly #now: () => number;

  constructor(options: HmacTokenVerifierOptions) {
    if (!options.secret || options.secret.length === 0) {
      throw new Error("HmacTokenVerifier requires a non-empty secret");
    }
    this.#secret = options.secret;
    this.#now = options.now ?? (() => Math.floor(Date.now() / 1000));
  }

  async verify(rawToken: string | null | undefined): Promise<TokenClaims> {
    if (typeof rawToken !== "string" || rawToken.trim().length === 0) {
      throw unauthorized("missing_token", "No Kiln sponsor token was supplied for this session.");
    }

    const token = rawToken.trim();
    const parts = token.split(".");
    if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
      throw unauthorized("malformed_token", "Token is not a Kiln v1 sponsor token.");
    }

    const payloadSegment = parts[1] as string;
    const signatureSegment = parts[2] as string;
    const expected = Buffer.from(signPayload(payloadSegment, this.#secret), "base64url" as BufferEncoding);
    const given = b64urlDecode(signatureSegment);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw unauthorized("bad_signature", "Token signature did not verify.");
    }

    let raw: RawPayload;
    try {
      raw = JSON.parse(b64urlDecode(payloadSegment).toString("utf8")) as RawPayload;
    } catch {
      throw unauthorized("malformed_token", "Token payload is not valid JSON.");
    }

    if (typeof raw.sub !== "string" || raw.sub.length === 0) {
      throw unauthorized("missing_claim", "Token is missing a sponsor subject.");
    }
    if (typeof raw.room !== "string" || raw.room.length === 0) {
      throw unauthorized("missing_claim", "Token is not bound to a room.");
    }
    if (typeof raw.exp !== "number" || !Number.isFinite(raw.exp)) {
      throw unauthorized("missing_claim", "Token has no expiry.");
    }
    if (raw.exp <= this.#now()) {
      throw unauthorized("expired", "Token has expired; ask the sponsor for a fresh one.");
    }

    const scopeValues = Array.isArray(raw.scope)
      ? raw.scope.filter((s): s is string => typeof s === "string")
      : [];

    return {
      sponsorId: raw.sub,
      roomId: raw.room,
      // Unknown scopes are dropped, never granted: a forward-compatible token
      // from a newer issuer must not unlock anything this build cannot enforce.
      scopes: knownScopes(scopeValues),
      issuedAt: typeof raw.iat === "number" ? raw.iat : 0,
      expiresAt: raw.exp,
      tokenId: typeof raw.jti === "string" ? raw.jti : "",
    };
  }
}

/**
 * Accepts `Bearer <token>` (any casing of the scheme) or a bare token, so the
 * same helper serves an `Authorization` header and an env var.
 */
export function extractBearerToken(headerOrToken: string | null | undefined): string | null {
  if (typeof headerOrToken !== "string") return null;
  const value = headerOrToken.trim();
  if (value.length === 0) return null;
  const match = /^bearer\s+(.+)$/i.exec(value);
  return (match?.[1] ?? value).trim();
}

/** stdio sessions carry their token in the environment, never in argv. */
export function tokenFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const direct = extractBearerToken(env["KILN_MCP_TOKEN"]);
  if (direct) return direct;
  return extractBearerToken(env["KILN_MCP_AUTHORIZATION"]);
}
