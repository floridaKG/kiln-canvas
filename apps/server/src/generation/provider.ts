/**
 * The one place a variant provider default lives. The HTTP client itself
 * (`openai-compatible.ts`) carries no hostname: it is handed a `baseUrl`, an
 * `apiKey` and a `model`, so any OpenAI-compatible endpoint (Fireworks, OpenAI, a
 * local llama.cpp, a client's own gateway) is configured here and nowhere else.
 *
 * Nothing in this module logs, echoes or embeds a key. `resolveVariantProvider`
 * reports *presence*, never a value: a missing key is a configuration error that
 * names the variables, not the secret.
 */

export type VariantProviderConfig = {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
};

type Env = Readonly<Record<string, string | undefined>>;

/** The endpoint used when nothing names one. Data here, not a literal in the client. */
export const DEFAULT_VARIANT_BASE_URL = 'https://api.fireworks.ai/inference/v1';

/** The model used when nothing names one: the provider picks. */
export const DEFAULT_VARIANT_MODEL = 'auto';

/**
 * The variables that may name the endpoint, in precedence order. The Kiln-specific
 * name wins, then the historical Fireworks name, then the names a BYO OpenAI-style
 * setup already has exported.
 */
export const VARIANT_BASE_URL_ENV = [
  'KILN_VARIANT_BASE_URL',
  'FIREWORKS_BASE_URL',
  'OPENAI_BASE_URL',
] as const;

export const VARIANT_API_KEY_ENV = [
  'KILN_VARIANT_API_KEY',
  'FIREWORKS_API_KEY',
  'OPENAI_API_KEY',
] as const;

export const VARIANT_MODEL_ENV = [
  'KILN_VARIANT_MODEL',
  'FIREWORKS_MODEL',
  'OPENAI_MODEL',
] as const;

function firstSet(env: Env, names: readonly string[]): string | null {
  for (const name of names) {
    const value = (env[name] ?? '').trim();
    if (value.length > 0) return value;
  }
  return null;
}

/** True when any of the variables that may carry a key is set. Presence only. */
export function hasVariantProviderKey(env: Env): boolean {
  return firstSet(env, VARIANT_API_KEY_ENV) !== null;
}

/**
 * Resolves the provider from an environment record. Returns `null` when no key is
 * configured: a room without a provider still races, on the deterministic sweep.
 *
 * The key and the URL resolve independently, so pointing at a BYO endpoint means
 * setting a URL *and* a key (for example `KILN_VARIANT_BASE_URL` with
 * `KILN_VARIANT_API_KEY`, or the usual `OPENAI_BASE_URL` / `OPENAI_API_KEY` pair).
 */
export function resolveVariantProvider(env: Env): VariantProviderConfig | null {
  const apiKey = firstSet(env, VARIANT_API_KEY_ENV);
  if (apiKey === null) return null;
  return {
    baseUrl: firstSet(env, VARIANT_BASE_URL_ENV) ?? DEFAULT_VARIANT_BASE_URL,
    apiKey,
    model: firstSet(env, VARIANT_MODEL_ENV) ?? DEFAULT_VARIANT_MODEL,
  };
}
