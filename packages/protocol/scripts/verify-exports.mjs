// Plain-Node proof of the @kiln/protocol export contract.
//
// Why this exists: the first L03 cut exported ./src/index.ts while the sources
// import each other with .js specifiers. Vitest transpiles and papered over it,
// but `node -e "import('@kiln/protocol')"` failed with ERR_MODULE_NOT_FOUND on
// ./ids.js. This script runs under the real node resolver against the built
// package, so a regression to TS-source exports fails the build instead of a
// downstream lane.
import { strict as assert } from 'node:assert';

const mod = await import('@kiln/protocol');

const requiredSchemas = ['Room', 'Card', 'Revision', 'ScopedToken', 'MCP_TOOL_CONTRACTS'];
for (const name of requiredSchemas) {
  assert.equal(typeof mod[name], 'object', `@kiln/protocol is missing ${name}`);
}
for (const name of ['toSharedPayload', 'evaluateStaleness', 'checkCapability']) {
  assert.equal(typeof mod[name], 'function', `@kiln/protocol is missing ${name}`);
}
assert.equal(typeof mod.Room.parse, 'function', 'Room must be a Zod schema at runtime');
assert.equal(typeof mod.Card.parse, 'function', 'Card must be a Zod schema at runtime');

// A real parse through the built code, not just an import.
const parsed = mod.Room.parse({
  id: 'room_verify1',
  name: 'Verify Room',
  ownerSponsorId: 'spn_verify1',
  memberSponsorIds: ['spn_verify1'],
  privacyMode: 'shared',
  settings: { gridSize: 16, snapToGrid: true, maxCards: 200 },
  createdAt: '2026-12-15T00:00:00.000Z',
});
assert.equal(parsed.name, 'Verify Room');

console.log(`@kiln/protocol plain-node import OK (${Object.keys(mod).length} exports)`);
