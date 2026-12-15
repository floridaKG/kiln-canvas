import type { LiveCheck, PrototypeSource } from '@kiln/protocol';
import { fusePrototypeSource } from '../merge/fuse.ts';
import { placeholdersIn, renderSource } from './render.ts';
import {
  VariantGenerationError,
  type ComposeRequest,
  type ProposedVariant,
  type VariantGenerator,
  type VariantRequest,
} from './seam.ts';

/**
 * The offline generator. It is not a model and does not pretend to be one: it
 * sweeps the prototype's `{{placeholder}}` params across a ladder anchored to the
 * check bar's own viewport, and it degrades one assertion at a time, in the suite's
 * order. That gives a race a real spread of scores with exactly one clean candidate,
 * deterministically, with no network and no clock.
 */

/** One way to fail exactly one assertion, using only a text edit on the source. */
type Degradation = {
  readonly kind: LiveCheck['kind'];
  readonly apply: (source: PrototypeSource, index: number) => PrototypeSource;
};

function degradationsFor(checks: readonly LiveCheck[]): Degradation[] {
  const degradations: Degradation[] = [];
  const seen = new Set<LiveCheck['kind']>();
  for (const check of checks) {
    if (seen.has(check.kind)) continue;
    seen.add(check.kind);
    switch (check.kind) {
      case 'console-error':
        degradations.push({
          kind: check.kind,
          apply: (source, index) => ({
            ...source,
            js: `${source.js}\nconsole.error("race probe ${index}");`,
          }),
        });
        break;
      case 'overflow':
        degradations.push({
          kind: check.kind,
          apply: (source, index) => ({
            ...source,
            css: `${source.css}\n.kiln-race-probe-${index} { width: ${check.viewportWidth + 240}px; }`,
          }),
        });
        break;
      case 'a11y':
        degradations.push({
          kind: check.kind,
          apply: (source, index) => ({
            ...source,
            html: `${source.html}<img src="kiln-race-probe-${index}.png">`,
          }),
        });
        break;
      case 'contrast':
        degradations.push({
          kind: check.kind,
          apply: (source) => ({
            ...source,
            css: `${source.css}\n${check.selector} { color: #f4f4f4; background-color: #ffffff; }`,
          }),
        });
        break;
      case 'dom-assertion':
        // Deleting an asserted element is not a safe text edit, so this one is not
        // degraded: a race simply cannot produce a spread from it alone.
        break;
    }
  }
  return degradations;
}

/**
 * The sweep is anchored to the widest viewport the check bar measures, so the first
 * candidate is safely inside it and later candidates tighten from there.
 */
function ladderBase(checks: readonly LiveCheck[]): number {
  for (const check of checks) {
    if (check.kind === 'overflow') return Math.max(1, check.viewportWidth - 70);
  }
  return 120;
}

function ladderValue(base: number, index: number): number {
  return Math.max(1, base - 40 * index);
}

function labelFor(request: VariantRequest, index: number): string {
  const stem = request.direction === undefined ? 'race' : request.direction.label;
  return `${stem} ${index + 1}`.slice(0, 80);
}

function rationaleFor(
  request: VariantRequest,
  index: number,
  placeholders: readonly string[],
  value: number,
  applied: readonly Degradation[],
): string {
  const swept =
    placeholders.length === 0
      ? 'no placeholders in the source'
      : `${placeholders.join(', ')} = ${value}`;
  const degraded =
    applied.length === 0
      ? 'no assertion degraded'
      : `degrades ${applied.map((entry) => entry.kind).join(', ')}`;
  const steer = request.direction?.rationale;
  const prefix = steer === undefined ? '' : `${steer}; `;
  return `${prefix}deterministic sweep ${index + 1}: ${swept}; ${degraded}`.slice(0, 300);
}

export class DeterministicVariantGenerator implements VariantGenerator {
  async generate(request: VariantRequest): Promise<readonly ProposedVariant[]> {
    const placeholders = placeholdersIn(request.baseRevision.source);
    const degradations = degradationsFor(request.suite.checks);
    const base = ladderBase(request.suite.checks);
    const proposed: ProposedVariant[] = [];
    for (let index = 0; index < request.count; index += 1) {
      const value = ladderValue(base, index);
      const params: Record<string, number> = {};
      for (const name of placeholders) params[name] = value;
      let source = renderSource(request.baseRevision.source, params);
      const applied = degradations.slice(0, Math.min(index, degradations.length));
      for (const degradation of applied) source = degradation.apply(source, index);
      proposed.push({
        direction: {
          label: labelFor(request, index),
          rationale: rationaleFor(request, index, placeholders, value, applied),
        },
        source,
      });
    }
    return proposed;
  }

  async compose(request: ComposeRequest): Promise<ProposedVariant> {
    const fusion = fusePrototypeSource(
      request.sourceRevision.source,
      request.targetRevision.source,
      request.parts,
    );
    if (fusion.missing.length > 0) {
      throw new VariantGenerationError(
        'missing-parts',
        `source revision ${request.sourceRevision.revisionId} does not contain ${fusion.missing.join(', ')}`,
      );
    }
    const taken = request.parts.map((part) => part.label ?? part.selector).join(', ');
    return {
      direction: {
        label: `fused ${request.parts.length} part(s)`.slice(0, 80),
        rationale: `deterministic fusion of ${taken}`.slice(0, 300),
      },
      source: fusion.source,
    };
  }
}
