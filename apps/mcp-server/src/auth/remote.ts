/**
 * Remote token verification against the room authority.
 *
 * `apps/server` issues **opaque** bearer secrets and stores only their SHA-256
 * hash; the scopes live in the server's token row, not in the string. The MCP
 * adapter therefore cannot verify a production token locally — it asks the
 * authority what the token means and receives the protocol's `ScopedToken`.
 *
 * That is also the stronger design: the secret never has to be shared with the
 * adapter process, revocation is immediate (the row is gone), and a token from a
 * newer issuer can only ever grant scopes this build already knows.
 *
 * `HmacTokenVerifier` remains for local development and unit tests.
 */

import { ScopedToken } from "@kiln/protocol";
import { TokenError, extractBearerToken, type TokenVerifier, type VerifiedToken } from "./token.js";

export interface RemoteTokenVerifierOptions {
  /** Room authority base URL, e.g. http://127.0.0.1:8787 */
  serverUrl: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Clock injection for expiry tests. */
  now?: () => number;
}

interface IntrospectionBody {
  active?: unknown;
  token?: unknown;
}

export class RemoteTokenVerifier implements TokenVerifier {
  readonly #introspectUrl: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;

  constructor(options: RemoteTokenVerifierOptions) {
    if (!options.serverUrl || options.serverUrl.trim().length === 0) {
      throw new Error("RemoteTokenVerifier requires the room server URL");
    }
    this.#introspectUrl = `${options.serverUrl.trim().replace(/\/+$/, "")}/api/tokens/introspect`;
    this.#timeoutMs = options.timeoutMs ?? 10_000;
    this.#fetch = options.fetchImpl ?? globalThis.fetch;
    this.#now = options.now ?? (() => Date.now());
  }

  async verify(rawToken: string | null | undefined): Promise<VerifiedToken> {
    const bearer = extractBearerToken(rawToken);
    if (bearer === null) {
      throw new TokenError("missing", "No Kiln sponsor token was supplied for this session.");
    }

    let response: Response;
    try {
      response = await this.#fetch(this.#introspectUrl, {
        method: "POST",
        signal: AbortSignal.timeout(this.#timeoutMs),
        headers: { authorization: `Bearer ${bearer}`, accept: "application/json" },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new TokenError("unavailable", `Room server unreachable while verifying the token: ${message}`);
    }

    if (!response.ok) {
      throw new TokenError("unavailable", `Room server could not verify the token (status ${response.status}).`);
    }

    let body: IntrospectionBody;
    try {
      body = (await response.json()) as IntrospectionBody;
    } catch {
      throw new TokenError("malformed", "Room server returned a non-JSON token introspection.");
    }

    // `active: false` covers unknown, revoked and expired tokens: the authority
    // deliberately does not say which, so a probe cannot distinguish them.
    if (body.active !== true || body.token === null || body.token === undefined) {
      throw new TokenError("inactive", "This token is not active for any Kiln room.");
    }

    const parsed = ScopedToken.safeParse(body.token);
    if (!parsed.success) {
      throw new TokenError(
        "invalid-claims",
        `Room server returned claims that are not a scoped token: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      );
    }

    // Belt and braces: an authority that hands back an already-expired row (clock
    // skew, a long-lived process) must not let the call through here.
    if (Date.parse(parsed.data.expiresAt) <= this.#now()) {
      throw new TokenError("expired", "Token has expired; ask the sponsor for a fresh one.");
    }

    return parsed.data;
  }
}
