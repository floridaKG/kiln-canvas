/**
 * Runtime configuration. Everything comes from the environment; the sponsor
 * token is never a CLI argument (argv is visible in `ps`).
 */

export interface McpServerConfig {
  /** Room authority server base URL. */
  serverUrl: string;
  /** Shared HMAC secret for the local verifier. */
  tokenSecret: string;
  /** Per-request timeout towards the room server. */
  requestTimeoutMs: number;
  http: {
    host: string;
    port: number;
    /** JSON-RPC endpoint path. */
    path: string;
  };
}

function requireEnv(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing required environment variable ${key}`);
  }
  return value.trim();
}

function intEnv(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (typeof raw !== "string" || raw.trim().length === 0) return fallback;
  const parsed = Number.parseInt ? Number.parseInt(raw, 10) : Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Environment variable ${key} must be a positive integer`);
  }
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpServerConfig {
  return {
    serverUrl: requireEnv(env, "KILN_SERVER_URL"),
    tokenSecret: requireEnv(env, "KILN_MCP_TOKEN_SECRET"),
    requestTimeoutMs: intEnv(env, "KILN_MCP_REQUEST_TIMEOUT_MS", 15_000),
    http: {
      host: env["KILN_MCP_HTTP_HOST"]?.trim() || "127.0.0.1",
      port: intEnv(env, "KILN_MCP_HTTP_PORT", 8788),
      path: env["KILN_MCP_HTTP_PATH"]?.trim() || "/mcp",
    },
  };
}
