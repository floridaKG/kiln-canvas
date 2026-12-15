import { DeterministicVariantGenerator } from './deterministic.ts';
import { DEFAULT_FIREWORKS_BASE_URL, DEFAULT_FIREWORKS_MODEL, NexusVariantGenerator } from './nexus.ts';
import type { VariantGenerator } from './seam.ts';

export type GeneratorKind = 'nexus' | 'deterministic';

type Env = Readonly<Record<string, string | undefined>>;

/**
 * `KILN_VARIANT_GENERATOR` decides; without it, a key means Nexus and no key means
 * the offline sweep. The default is deliberately the safe one: a room with no key
 * still races, and nothing silently reaches out to the network.
 */
export function selectGeneratorKind(env: Env): GeneratorKind {
  const choice = env['KILN_VARIANT_GENERATOR']?.trim();
  if (choice === undefined || choice.length === 0) {
    return (env['FIREWORKS_API_KEY'] ?? '').trim().length > 0 ? 'nexus' : 'deterministic';
  }
  if (choice === 'nexus' || choice === 'deterministic') return choice;
  throw new Error(`KILN_VARIANT_GENERATOR must be nexus or deterministic, got "${choice}"`);
}

/**
 * Builds the configured generator. The key is passed straight into the Nexus client
 * and is never part of an error: the only failure that mentions configuration names
 * the variable that is missing, not its value.
 */
export function variantGeneratorFromEnv(env: Env = process.env): VariantGenerator {
  const kind = selectGeneratorKind(env);
  if (kind === 'deterministic') return new DeterministicVariantGenerator();
  const apiKey = (env['FIREWORKS_API_KEY'] ?? '').trim();
  if (apiKey.length === 0) {
    throw new Error('KILN_VARIANT_GENERATOR=nexus needs FIREWORKS_API_KEY to be set');
  }
  return new NexusVariantGenerator({
    apiKey,
    baseUrl: env['FIREWORKS_BASE_URL'] ?? DEFAULT_FIREWORKS_BASE_URL,
    model: env['FIREWORKS_MODEL'] ?? DEFAULT_FIREWORKS_MODEL,
  });
}
