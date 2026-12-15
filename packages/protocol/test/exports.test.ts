import { describe, expect, it } from 'vitest';
import * as protocol from '@kiln/protocol';

/**
 * Regression guard for the L03 integration defect Hermes caught: the package
 * exported TS source with `.js` specifiers, so the export map only worked inside
 * vitest's transpiler. Importing through the package name (not `../src`) pins the
 * built dist entrypoint, and `scripts/verify-exports.mjs` proves the same import
 * under the real node resolver during `pnpm build`.
 */
describe('@kiln/protocol package boundary', () => {
  it('exposes the shared schema surface through the package entrypoint', () => {
    expect(typeof protocol.Room.parse).toBe('function');
    expect(typeof protocol.Card.parse).toBe('function');
    expect(typeof protocol.Revision.parse).toBe('function');
    expect(typeof protocol.ScopedToken.parse).toBe('function');
    expect(typeof protocol.toSharedPayload).toBe('function');
    expect(Object.keys(protocol.MCP_TOOL_CONTRACTS).length).toBeGreaterThan(0);
  });

  it('exposes the loop, variant and trial contract through the package entrypoint', () => {
    // The variant tree and the loop surface are protocol shapes, not server-local
    // ones: a client rebuilds both from this entrypoint alone.
    expect(typeof protocol.AutoresearchLoop.parse).toBe('function');
    expect(typeof protocol.Variant.parse).toBe('function');
    expect(typeof protocol.VariantDirection.parse).toBe('function');
    expect(typeof protocol.Trial.parse).toBe('function');
    expect(typeof protocol.MergeStatus.parse).toBe('function');
    expect(typeof protocol.RoomSnapshot.parse).toBe('function');
    expect(typeof protocol.WsServerEvent.parse).toBe('function');
  });

  it('parses a room through the built entrypoint', () => {
    const room = protocol.Room.parse({
      id: 'room_test1',
      name: 'Test Room',
      ownerSponsorId: 'spn_test1',
      memberSponsorIds: ['spn_test1'],
      privacyMode: 'shared',
      settings: { gridSize: 16, snapToGrid: true, maxCards: 200 },
      createdAt: '2026-12-15T00:00:00.000Z',
    });
    expect(room.memberSponsorIds).toEqual(['spn_test1']);
  });
});
