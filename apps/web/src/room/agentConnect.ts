import type { Scope } from '@kiln/protocol';

/**
 * The scope presets Connect My Agent offers, and the one place a preset becomes
 * real scope strings. The server caps a token at the sponsor's role, so a preset
 * the human cannot carry is offered as unavailable rather than silently narrowed:
 * the human sees what their agent will and will not be able to do.
 *
 * Every scope here is from the protocol's v1 vocabulary. Promotion scopes are
 * absent by design: an agent can propose, never approve.
 */
export type AgentPresetId = 'read' | 'propose' | 'write';

export interface AgentPreset {
  id: AgentPresetId;
  title: string;
  body: string;
  scopes: readonly Scope[];
}

export const AGENT_PRESETS: readonly AgentPreset[] = [
  {
    id: 'read',
    title: 'Read-only',
    body: 'Reads the board and its history. Every write is refused.',
    scopes: ['room:read', 'object:read'],
  },
  {
    id: 'propose',
    title: 'Propose',
    body: 'Reads, proposes revisions and asks for review. You still approve.',
    scopes: ['room:read', 'object:read', 'revision:propose', 'review:request'],
  },
  {
    id: 'write',
    title: 'Write own cards',
    body: 'Also moves cards and writes a prototype’s live state. Still cannot approve.',
    scopes: ['room:read', 'object:read', 'revision:propose', 'review:request', 'object:write', 'state:write'],
  },
];

export interface OfferedPreset extends AgentPreset {
  /** False when this human's own role cannot carry the preset's scopes. */
  enabled: boolean;
  missing: Scope[];
}

/** Presets annotated with what the signed-in human can actually grant. */
export function offeredPresets(humanScopes: readonly string[]): OfferedPreset[] {
  return AGENT_PRESETS.map((preset) => {
    const missing = preset.scopes.filter((scope) => !humanScopes.includes(scope));
    return { ...preset, enabled: missing.length === 0, missing };
  });
}

/** The preset to select when the dialog opens: the most capable one this human may grant. */
export function defaultPresetId(offered: readonly OfferedPreset[]): AgentPresetId {
  const usable = offered.filter((preset) => preset.enabled);
  const richest = usable.reduce<OfferedPreset | null>(
    (best, preset) => (best === null || preset.scopes.length > best.scopes.length ? preset : best),
    null,
  );
  return richest?.id ?? 'read';
}

/**
 * The scopes for the preset the human confirmed. Throws instead of narrowing: a
 * token that quietly carries less than the dialog promised is a lie the user
 * discovers mid-session.
 */
export function scopesForPreset(id: AgentPresetId, humanScopes: readonly string[]): Scope[] {
  const preset = AGENT_PRESETS.find((candidate) => candidate.id === id);
  if (preset === undefined) throw new Error(`unknown agent preset ${String(id)}`);
  const overreach = preset.scopes.filter((scope) => !humanScopes.includes(scope));
  if (overreach.length > 0) {
    throw new Error(
      `your role cannot grant ${overreach.join(', ')}; pick a narrower preset for this agent`,
    );
  }
  return [...preset.scopes];
}
