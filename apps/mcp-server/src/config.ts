/**
 * Configuration from the environment.
 *
 * The sponsor token is read from `KILN_MCP_TOKEN` / `KILN_MCP_AUTHORIZATION`
 * only. It is never accepted on the command line, where `ps` would expose it.
 */

export interface Config {
  serverUrl: string;
  tokenSecret: string;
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
  return {
    serverUrl: required(env, "KILN_SERVER_URL"),
    tokenSecret: required(env, "KILN_MCP_TOKEN_SECRET"),
    requestTimeoutMs: positiveInt(env, "KILN_MCP_REQUEST_TIMEOUT_MS", 15_000),
    http: {
      host: env["KILN_MCP_HTTP_HOST"]?.trim() || "127.0.0.1",
      port: positiveInt(env, "KILN_MCP_HTTP_PORT", 8788),
      path: env["KILN_MCP_HTTP_PATH"]?.trim() || "/mcp",
    },
  };
}
