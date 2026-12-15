import { DeterministicVariantGenerator } from './deterministic.ts';
import { OpenAiCompatibleVariantGenerator } from './openai-compatible.ts';
import { hasVariantProviderKey, resolveVariantProvider } from './provider.ts';
import { DeterministicRippleDrafter, type RippleDrafter } from './ripple.ts';
import { OpenAiCompatibleRippleDrafter } from './ripple-openai.ts';
import type { VariantGenerator } from './seam.ts';

/**
 * `provider` is any OpenAI-compatible endpoint; `nexus` is the historical name for
 * the same thing and is accepted so an existing deployment keeps working.
 */
export type GeneratorKind = 'provider' | 'deterministic';

type Env = Readonly<Record<string, string | undefined>>;

const KIND_ALIASES: Readonly<Record<string, GeneratorKind>> = {
  provider: 'provider',
  nexus: 'provider',
  deterministic: 'deterministic',
};

/**
 * `KILN_VARIANT_GENERATOR` decides; without it, a configured key means the provider
 * and no key means the offline sweep. The default is deliberately the safe one: a
 * room with no key still races, and nothing silently reaches out to the network.
 */
export function selectGeneratorKind(env: Env): GeneratorKind {
  const choice = env['KILN_VARIANT_GENERATOR']?.trim();
  if (choice === undefined || choice.length === 0) {
    return hasVariantProviderKey(env) ? 'provider' : 'deterministic';
  }
  const kind = KIND_ALIASES[choice];
  if (kind !== undefined) return kind;
  throw new Error(
    `KILN_VARIANT_GENERATOR must be provider or deterministic, got "${choice}"`,
  );
}

/**
 * The default factory. The server calls this once, at construction, and hands the
 * result to the loop runner and the merge synthesizer as an injected dependency, so
 * a different generator can be supplied (by a test, or later by a UI provider
 * switcher) without touching an endpoint.
 *
 * The key travels straight into the client and is never part of an error: the only
 * failure that mentions configuration names the variables that are missing, not any
 * value they hold.
 */
export function variantGeneratorFromEnv(env: Env = process.env): VariantGenerator {
  const kind = selectGeneratorKind(env);
  if (kind === 'deterministic') return new DeterministicVariantGenerator();
  const provider = resolveVariantProvider(env);
  if (provider === null) {
    throw new Error(
      'KILN_VARIANT_GENERATOR=provider needs KILN_VARIANT_API_KEY (or FIREWORKS_API_KEY, or OPENAI_API_KEY) to be set',
    );
  }
  return new OpenAiCompatibleVariantGenerator(provider);
}

/**
 * The ripple drafter follows the same choice as the variant generator: a configured
 * key means the OpenAI-compatible client, no key means the deterministic
 * reconciliation. A provider that is configured but unreachable still falls back, so
 * the choice never leaves a ripple click with nothing to propose.
 */
export function rippleDrafterFromEnv(env: Env = process.env): RippleDrafter {
  const kind = selectGeneratorKind(env);
  if (kind === 'deterministic') return new DeterministicRippleDrafter();
  const provider = resolveVariantProvider(env);
  if (provider === null) {
    throw new Error(
      'KILN_VARIANT_GENERATOR=provider needs KILN_VARIANT_API_KEY (or FIREWORKS_API_KEY, or OPENAI_API_KEY) to be set',
    );
  }
  return new OpenAiCompatibleRippleDrafter(provider);
}
