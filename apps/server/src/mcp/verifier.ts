import { TokenError, extractBearerToken, type TokenVerifier, type VerifiedToken } from '@kiln/mcp-server';
import { hashTokenSecret } from '../auth.ts';
import type { Repository } from '../store/repository.ts';

/**
 * The production `TokenVerifier` the mounted MCP transport uses (decision D3).
 *
 * A bearer secret is looked up in this server's own scoped-token store, so there
 * is exactly one token format and one issuer: the `ScopedToken` a store row holds
 * is the artifact `checkCapability` reads, and nothing here mints or re-derives
 * one. Expiry is deliberately left to `checkCapability` per tool call, which is
 * where the REST surface decides it too, so both transports refuse at the same
 * moment for the same reason.
 */
export function createStoreTokenVerifier(repository: Repository): TokenVerifier {
  return {
    async verify(rawToken: string | null | undefined): Promise<VerifiedToken> {
      const secret = extractBearerToken(rawToken);
      if (secret === null) {
        throw new TokenError('missing', 'No Kiln sponsor token was supplied for this session.');
      }
      const stored = repository.tokenByHash(hashTokenSecret(secret));
      if (stored === null) {
        throw new TokenError('malformed', 'Token is not a token this room server issued.');
      }
      return stored.token;
    },
  };
}
