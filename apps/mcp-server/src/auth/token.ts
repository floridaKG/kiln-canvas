/**
 * Token verification.
 *
 * The verified artifact is a `ScopedToken` from `@kiln/protocol`: it carries
 * `sponsorId`, `roomId`, `scopes`, `issuedAt`, `expiresAt`. That object — never a
 * tool argument — is what `checkCapability` reads.
 *
 * Wire format (development verifier; `apps/server` issues the real tokens):
 *
 *   kiln_v1.<base64url(payload JSON)>.<base64url(hmac-sha256(secret, "kiln_v1." + payload))>
 *
 * payload = { v: 1, sub: spn_…, room: room_…, scope: Scope[], iat: ISO, exp: ISO, jti: tok_… }
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { Scope, ScopedToken } from "@kiln/protocol";
import type { z } from "zod";

export type VerifiedToken = z.infer<typeof ScopedToken>;

export const TOKEN_PREFIX = "kiln_v1";

/**
 * Why a token was refused. Surfaced to the caller in the error message only.
 *
 * `inactive` and `unavailable` only arise from the remote verifier: the authority
 * does not distinguish unknown, revoked and expired tokens, and a network failure
 * is not the caller's fault but still must not authenticate anyone.
 */
export type TokenRefusal =
  | "missing"
  | "malformed"
  | "bad-signature"
  | "expired"
  | "invalid-claims"
  | "inactive"
  | "unavailable";

export class TokenError extends Error {
  readonly refusal: TokenRefusal;

  constructor(refusal: TokenRefusal, message: string) {
    super(message);
    this.name = "TokenError";
    this.refusal = refusal;
  }
}

interface RawPayload {
  sub?: unknown;
  room?: unknown;
  scope?: unknown;
  iat?: unknown;
  exp?: unknown;
  jti?: unknown;
}

export function signPayload(payloadSegment: string, secret: string | Buffer): string {
  return createHmac("sha256", secret).update(`${TOKEN_PREFIX}.${payloadSegment}`).digest("base64url");
}

export interface TokenVerifier {
  verify(rawToken: string | null | undefined): Promise<VerifiedToken>;
}

export interface HmacTokenVerifierOptions {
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
    this.#now = options.now ?? (() => Date.now());
  }

  async verify(rawToken: string | null | undefined): Promise<VerifiedToken> {
    // Accept both a bare token and an `Authorization: Bearer …` value, so the
    // stdio path (env) and the HTTP path (header) share one verifier.
    const bearer = extractBearerToken(rawToken);
    if (bearer === null) {
      throw new TokenError("missing", "No Kiln sponsor token was supplied for this session.");
    }

    const parts = bearer.split(".");
    if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) {
      throw new TokenError("malformed", "Token is not a Kiln v1 sponsor token.");
    }

    const payloadSegment = parts[1] as string;
    const signatureSegment = parts[2] as string;
    const expected = Buffer.from(signPayload(payloadSegment, this.#secret), "base64url" as BufferEncoding);
    const given = Buffer.from(signatureSegment, "base64url" as BufferEncoding);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      throw new TokenError("bad-signature", "Token signature did not verify.");
    }

    let raw: RawPayload;
    try {
      raw = JSON.parse(Buffer.from(payloadSegment, "base64url").toString("utf8")) as RawPayload;
    } catch {
      throw new TokenError("malformed", "Token payload is not valid JSON.");
    }

    if (typeof raw.exp !== "string" || Number.isNaN(Date.parse(raw.exp))) {
      throw new TokenError("invalid-claims", "Token has no expiry.");
    }
    if (Date.parse(raw.exp) <= this.#now()) {
      throw new TokenError("expired", "Token has expired; ask the sponsor for a fresh one.");
    }

    // Unknown scope strings are dropped, never granted: a token from a newer
    // issuer must not unlock anything this build cannot enforce.
    const known = new Set<string>(Scope.options);
    const scopes = Array.isArray(raw.scope)
      ? (raw.scope.filter((value): value is string => typeof value === "string" && known.has(value)) as z.infer<
          typeof Scope
        >[])
      : [];

    const parsed = ScopedToken.safeParse({
      tokenId: raw.jti,
      sponsorId: raw.sub,
      roomId: raw.room,
      scopes,
      issuedAt: raw.iat,
      expiresAt: raw.exp,
    });
    if (!parsed.success) {
      throw new TokenError("invalid-claims", `Token claims are not a valid scoped token: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    }
    return parsed.data;
  }
}

/** Accepts `Bearer <token>` in any casing, or a bare token. */
export function extractBearerToken(headerOrToken: string | null | undefined): string | null {
  if (typeof headerOrToken !== "string") return null;
  const value = headerOrToken.trim();
  if (value.length === 0) return null;
  const match = /^bearer\s+(.+)$/i.exec(value);
  return (match?.[1] ?? value).trim();
}

/** stdio sessions carry their token in the environment, never in argv. */
export function tokenFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  return extractBearerToken(env["KILN_MCP_TOKEN"]) ?? extractBearerToken(env["KILN_MCP_AUTHORIZATION"]);
}
