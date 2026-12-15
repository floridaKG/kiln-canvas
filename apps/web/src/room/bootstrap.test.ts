import { describe, expect, it } from 'vitest';
import { RoomSnapshot } from '@kiln/protocol';
import { fixtureSnapshot } from './fixtures';

/**
 * The live wiring is proven end-to-end in a browser; these cover the pure pieces:
 * that the REST payload the bootstrap depends on is exactly a protocol snapshot,
 * and that card placement survives the parse the client relies on.
 */
describe('bootstrap contract', () => {
  it('a room detail payload parses as a RoomSnapshot with cards and sponsors', () => {
    const snapshot = RoomSnapshot.parse(fixtureSnapshot());
    expect(snapshot.cards).toHaveLength(3);
    expect(snapshot.sponsors.length).toBeGreaterThanOrEqual(2);
    expect(snapshot.sponsors.some((sponsor) => sponsor.id === snapshot.room.ownerSponsorId)).toBe(true);
  });

  it('every card carries the geometry React Flow needs', () => {
    const snapshot = RoomSnapshot.parse(fixtureSnapshot());
    for (const card of snapshot.cards) {
      expect(Number.isFinite(card.x)).toBe(true);
      expect(Number.isFinite(card.y)).toBe(true);
      expect(card.width).toBeGreaterThan(0);
      expect(card.height).toBeGreaterThan(0);
      expect(Number.isInteger(card.zIndex)).toBe(true);
    }
  });

  it('rejects a snapshot whose owner is not a member', () => {
    const snapshot = fixtureSnapshot();
    expect(() =>
      RoomSnapshot.parse({ ...snapshot, room: { ...snapshot.room, memberSponsorIds: [] } }),
    ).toThrow();
  });
});
