/**
 * Configuration from the environment.
 *
 * The sponsor token is read from `KILN_MCP_TOKEN` / `KILN_MCP_AUTHORIZATION`
 * only. It is never accepted on the command line, where `ps` would expose it.
 *
 * Token verification has two modes:
 *   - `introspect` (default when no secret is configured): ask the room authority
 *     what the token means. This is the only mode that works with production
 *     tokens, which `apps/server` stores as opaque hashed secrets.
 *   - `hmac`: verify a locally signed `kiln_v1.…` token with a shared secret.
 *     Development and unit tests only.
 */

export interface Config {
  serverUrl: string;
  /** Shared HMAC secret; only meaningful in `hmac` mode. */
  tokenSecret: string | null;
  tokenVerification: "introspect" | "hmac";
  requestTimeoutMs: number;
  http: { host: string; port: number; path: string };
}

export class ConfigError extends Error {}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ConfigError(`${name} is required`);
  }
  return value.trim();
}

function optional(env: NodeJS.ProcessEnv, name: string): string | null {
  const value = env[name];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value.trim();
}

function positiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim().length === 0) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new ConfigError(`${name} must be a positive integer`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const tokenSecret = optional(env, "KILN_MCP_TOKEN_SECRET");
  const mode = optional(env, "KILN_MCP_TOKEN_VERIFY") ?? (tokenSecret === null ? "introspect" : "hmac");

  if (mode !== "introspect" && mode !== "hmac") {
    throw new ConfigError('KILN_MCP_TOKEN_VERIFY must be "introspect" or "hmac"');
  }
  if (mode === "hmac" && tokenSecret === null) {
    throw new ConfigError("KILN_MCP_TOKEN_SECRET is required when KILN_MCP_TOKEN_VERIFY=hmac");
  }

  return {
    serverUrl: required(env, "KILN_SERVER_URL"),
    tokenSecret,
    tokenVerification: mode,
    requestTimeoutMs: positiveInt(env, "KILN_MCP_REQUEST_TIMEOUT_MS", 15_000),
    http: {
      host: env["KILN_MCP_HTTP_HOST"]?.trim() || "127.0.0.1",
      // 0 is legal: bind an ephemeral port (the proof harness relies on it).
      port: env["KILN_MCP_HTTP_PORT"] === "0" ? 0 : positiveInt(env, "KILN_MCP_HTTP_PORT", 8788),
      path: env["KILN_MCP_HTTP_PATH"]?.trim() || "/mcp",
    },
  };
}
