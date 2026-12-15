/**
 * Sponsor-bound token claims.
 *
 * The token — not the tool arguments — is the only source of identity and
 * authorization. `sponsorId`, `roomId` and `scopes` are read from verified
 * claims; tool arguments cannot widen them, and no tool input schema even
 * accepts an identity field.
 */

export const KILN_SCOPES = ["room:read", "room:write", "review:request", "export:read"] as const;

export type KilnScope = (typeof KILN_SCOPES)[number];

export function isKilnScope(value: string): value is KilnScope {
  return (KILN_SCOPES as readonly string[]).includes(value);
}

/** Scopes this build knows how to enforce. Unknown values are dropped, never granted. */
export function knownScopes(values: readonly string[]): KilnScope[] {
  const out: KilnScope[] = [];
  for (const value of values) {
    if (isKilnScope(value) && !out.includes(value)) out.push(value);
  }
  return out;
}

export interface TokenClaims {
  /** Human sponsor this agent acts for. Agents never act as themselves. */
  readonly sponsorId: string;
  /** Single room this token is bound to. */
  readonly roomId: string;
  /** Scopes granted by the issuer. Empty means "authenticated, authorized for nothing". */
  readonly scopes: readonly KilnScope[];
  /** Unix seconds. */
  readonly issuedAt: number;
  /** Unix seconds. */
  readonly expiresAt: number;
  /** Opaque issuer-side identifier, used for revocation and audit. */
  readonly tokenId: string;
}

/**
 * Verifies a raw bearer token and returns its claims.
 *
 * Implementations may be local (HMAC, see `HmacTokenVerifier`) or remote (the
 * Room authority server in `apps/server`, once L04 lands). Tools depend only on
 * this interface, so swapping the verifier never touches tool code.
 */
export interface TokenVerifier {
  verify(rawToken: string | null | undefined): Promise<TokenClaims>;
}
