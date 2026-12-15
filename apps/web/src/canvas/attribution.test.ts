import { describe, expect, it } from 'vitest';
import { AgentSessionId, RoomId, SponsorId, type AgentSession, type PresenceEntry, type Sponsor } from '@kiln/protocol';
import {
  agentLabelsFrom,
  attributionOf,
  attributionText,
  groupPresence,
  initialsOf,
} from './attribution';

const alex = SponsorId.parse('spn_alex01');
const maya = SponsorId.parse('spn_maya01');
const sponsors: Sponsor[] = [
  { id: alex, displayName: 'Alex Rivera', color: '#2f5d8a', badge: 'alex-1' },
  { id: maya, displayName: 'Maya Chen', color: '#a04b2a', badge: 'maya-1' },
];

const alexSession = AgentSessionId.parse('ags_alex01');
const mayaSession = AgentSessionId.parse('ags_maya01');
const labels = new Map<string, string>([
  [String(alexSession), "Alex's Agent"],
  [String(mayaSession), "Maya's Agent"],
]);

describe('initialsOf', () => {
  it('takes the first letter of the first two words', () => {
    expect(initialsOf('Alex Rivera')).toBe('AR');
    expect(initialsOf('Maya')).toBe('M');
  });
});

describe('attributionOf', () => {
  it('credits a human as their own sponsor', () => {
    const attribution = attributionOf({ kind: 'human', sponsorId: alex }, sponsors, labels);
    expect(attribution.displayName).toBe('Alex Rivera');
    expect(attribution.kind).toBe('human');
    expect(attribution.agentLabel).toBeNull();
    expect(attributionText(attribution)).toBe('Alex Rivera');
  });

  it('names the agent session, never a bare "agent"', () => {
    const attribution = attributionOf(
      { kind: 'agent', sponsorId: alex, agentSessionId: alexSession },
      sponsors,
      labels,
    );
    expect(attribution.kind).toBe('agent');
    expect(attribution.agentLabel).toBe("Alex's Agent");
    expect(attributionText(attribution)).toBe("Alex Rivera · Alex's Agent");
    expect(attributionText(attribution)).not.toBe('agent');
  });

  it('still credits the sponsor on an agent action', () => {
    const attribution = attributionOf(
      { kind: 'agent', sponsorId: alex, agentSessionId: alexSession },
      sponsors,
      labels,
    );
    expect(attribution.sponsorId).toBe(String(alex));
    expect(attribution.displayName).toBe('Alex Rivera');
    expect(attribution.color).toBe('#2f5d8a');
  });

  it('names the sponsor\'s agent when this browser has no label for the session', () => {
    const attribution = attributionOf(
      { kind: 'agent', sponsorId: alex, agentSessionId: AgentSessionId.parse('ags_unknown') },
      sponsors,
      labels,
    );
    // A second browser only knows the session id; the fallback still reads as an
    // agent of the credited sponsor, and never as the sponsor alone.
    expect(attribution.agentLabel).toBe("Alex's agent");
    expect(attributionText(attribution)).not.toBe('Alex Rivera');
  });

  it('keeps two sponsors agents distinguishable', () => {
    const first = attributionOf({ kind: 'agent', sponsorId: alex, agentSessionId: alexSession }, sponsors, labels);
    const second = attributionOf({ kind: 'agent', sponsorId: maya, agentSessionId: mayaSession }, sponsors, labels);
    expect(first.color).not.toBe(second.color);
    expect(first.agentLabel).not.toBe(second.agentLabel);
    expect(first.key).not.toBe(second.key);
  });

  it('survives a sponsor that is not in the snapshot', () => {
    const attribution = attributionOf({ kind: 'human', sponsorId: SponsorId.parse('spn_gone') }, sponsors, labels);
    expect(attribution.displayName).toBe('Unknown sponsor');
  });
});

describe('groupPresence', () => {
  const presence: PresenceEntry[] = [
    { actor: { kind: 'human', sponsorId: alex }, displayName: 'Alex Rivera' },
    { actor: { kind: 'agent', sponsorId: alex, agentSessionId: alexSession }, displayName: 'Alex Rivera' },
    { actor: { kind: 'human', sponsorId: maya }, displayName: 'Maya Chen' },
    { actor: { kind: 'agent', sponsorId: maya, agentSessionId: mayaSession }, displayName: 'Maya Chen' },
  ];

  it('pairs a human with their own agent in one row', () => {
    const groups = groupPresence(presence, sponsors, labels);
    const alexGroup = groups.find((group) => group.displayName === 'Alex Rivera');
    expect(alexGroup?.human?.kind).toBe('human');
    expect(alexGroup?.agents.map((agent) => agent.agentLabel)).toEqual(["Alex's Agent"]);
  });

  it('gives each sponsor their own colour, so agents never look alike', () => {
    const groups = groupPresence(presence, sponsors, labels);
    const colors = groups.map((group) => group.color);
    expect(new Set(colors).size).toBe(groups.length);
  });

  it('shows an agent even when its sponsor is not present in person', () => {
    const agentOnly: PresenceEntry[] = [
      { actor: { kind: 'agent', sponsorId: alex, agentSessionId: alexSession }, displayName: 'Alex Rivera' },
    ];
    const [group] = groupPresence(agentOnly, sponsors, labels);
    expect(group?.human).toBeNull();
    expect(group?.agents).toHaveLength(1);
  });

  it('does not duplicate an agent that re-joins', () => {
    const joined: PresenceEntry[] = [
      { actor: { kind: 'agent', sponsorId: alex, agentSessionId: alexSession }, displayName: 'Alex Rivera' },
      { actor: { kind: 'agent', sponsorId: alex, agentSessionId: alexSession }, displayName: 'Alex Rivera' },
    ];
    const [group] = groupPresence(joined, sponsors, labels);
    expect(group?.agents).toHaveLength(1);
  });

  it('orders groups by sponsor name for a stable rail', () => {
    const groups = groupPresence(presence, sponsors, labels);
    expect(groups.map((group) => group.displayName)).toEqual(['Alex Rivera', 'Maya Chen']);
  });
});

describe('agentLabelsFrom', () => {
  it('keys labels by session id', () => {
    const session = {
      id: alexSession,
      agentLabel: "Alex's Agent",
      sponsorId: alex,
      roomId: RoomId.parse('room_00001'),
      startedAt: '2026-02-01T10:00:00.000Z',
    } as AgentSession;
    const map = agentLabelsFrom([session]);
    expect(map.get(String(alexSession))).toBe("Alex's Agent");
  });
});
