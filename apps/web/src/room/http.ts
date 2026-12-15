/**
 * The one JSON call shape the bootstrap, invites and joins share. `fetchImpl` is a
 * parameter rather than a global so the same code runs in a browser and under a
 * node test with a stubbed transport.
 */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null) throw new Error(`${what}: expected an object`);
  return value as Record<string, unknown>;
}

export function asString(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${what}: expected a non-empty string`);
  return value;
}

export interface CallOptions {
  token?: string;
  body?: unknown;
  /** Names the act in an error message: `join this room: invite … was already used`. */
  what?: string;
}

export async function call(
  fetchImpl: FetchLike,
  origin: string,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  init: CallOptions = {},
): Promise<unknown> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (init.token !== undefined) headers['authorization'] = `Bearer ${init.token}`;
  const response = await fetchImpl(`${origin}${path}`, {
    method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  const parsed: unknown = text.length === 0 ? undefined : JSON.parse(text);
  if (!response.ok) {
    const detail = asRecord(parsed, 'error');
    const message = typeof detail['message'] === 'string' ? detail['message'] : `HTTP ${response.status}`;
    throw new Error(`${init.what ?? `${method} ${path}`}: ${message}`);
  }
  return parsed;
}

/** The slice of `localStorage` this app uses, so a test can hold the same keys. */
export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}
