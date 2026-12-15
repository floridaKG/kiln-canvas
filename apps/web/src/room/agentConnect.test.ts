import { describe, expect, it } from 'vitest';
import { agentLabelFor } from './session';
import {
  AGENT_PRESETS,
  defaultPresetId,
  offeredPresets,
  scopesForPreset,
} from './agentConnect';

const CONTRIBUTOR = [
  'room:read',
  'object:read',
  'object:write',
  'revision:propose',
  'review:request',
  'revision:approve',
  'revision:decline',
  'revision:restore',
  'merge:approve',
  'state:write',
];
const OBSERVER = ['room:read', 'object:read'];

describe('scope presets map to real scope strings', () => {
  it('offers read-only, propose and write-own-cards in that order', () => {
    expect(AGENT_PRESETS.map((preset) => preset.id)).toEqual(['read', 'propose', 'write']);
  });

  it('never offers a promotion scope to an agent', () => {
    const humanOnly = ['revision:approve', 'revision:decline', 'revision:restore', 'merge:approve'];
    for (const preset of AGENT_PRESETS) {
      for (const scope of humanOnly) expect(preset.scopes).not.toContain(scope);
    }
  });

  it('a contributor may grant all three; an observer only read-only', () => {
    expect(offeredPresets(CONTRIBUTOR).map((preset) => preset.enabled)).toEqual([true, true, true]);
    expect(offeredPresets(OBSERVER).map((preset) => preset.enabled)).toEqual([true, false, false]);
  });

  it('defaults to the most capable preset the human can grant', () => {
    expect(defaultPresetId(offeredPresets(CONTRIBUTOR))).toBe('write');
    expect(defaultPresetId(offeredPresets(OBSERVER))).toBe('read');
  });

  it('refuses a preset the human cannot carry instead of silently narrowing it', () => {
    expect(scopesForPreset('read', OBSERVER)).toEqual(['room:read', 'object:read']);
    expect(() => scopesForPreset('write', OBSERVER)).toThrow(/cannot grant revision:propose.*object:write/);
  });

  it('asks for exactly the preset scopes, never the human’s promotion scopes', () => {
    const scopes = scopesForPreset('propose', CONTRIBUTOR);
    expect(scopes).toEqual(['room:read', 'object:read', 'revision:propose', 'review:request']);
    expect(scopes).not.toContain('merge:approve');
  });
});

describe('the label names the human who is actually signed in', () => {
  it('defaults from that sponsor’s display name', () => {
    expect(agentLabelFor('Maya Chen')).toBe("Maya's Agent");
    expect(agentLabelFor('Dev Patel')).toBe("Dev's Agent");
  });

  it('is not the hard-coded owner label whoever signed in', () => {
    expect(agentLabelFor('Maya Chen')).not.toBe(agentLabelFor('Alex Rivera'));
  });
});
