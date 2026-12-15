import { describe, expect, it } from 'vitest';
import {
  AgentSessionId,
  DecisionId,
  ObjectId,
  RevisionId,
  RoomId,
  SponsorId,
} from '../src/index.js';

describe('prefixed ids', () => {
  it('parses each id kind from its own prefix', () => {
    expect(RoomId.parse('room_a1b2c3')).toBe('room_a1b2c3');
    expect(ObjectId.parse('obj_0001')).toBe('obj_0001');
    expect(RevisionId.parse('rev_0001')).toBe('rev_0001');
    expect(SponsorId.parse('spn_alex')).toBe('spn_alex');
    expect(DecisionId.parse('dec_0001')).toBe('dec_0001');
    expect(AgentSessionId.parse('ags_alex')).toBe('ags_alex');
  });

  it('rejects a malformed id body', () => {
    for (const bad of ['room_', 'room_AB', 'room_a1b2c3!', 'a1b2c3', 'room_ 1234']) {
      expect(RoomId.safeParse(bad).success).toBe(false);
    }
  });

  it('rejects a cross-kind id', () => {
    expect(ObjectId.safeParse('room_a1b2c3').success).toBe(false);
    expect(RevisionId.safeParse('obj_0001').success).toBe(false);
    expect(SponsorId.safeParse('rev_0001').success).toBe(false);
  });
});
