import { z } from 'zod';
import { ActorIdentity } from './identity.js';
import { ObjectId } from './ids.js';
import { IsoDateTime, JsonValue } from './primitives.js';

/**
 * Room-scoped live state: the small amount of JSON a prototype's controls write so a
 * click in one browser reaches every other one. It is deliberately not card content -
 * content moves through immutable revisions and a human decision; state is the live,
 * last-write-wins channel that a mockup's counter or filter needs.
 *
 * A key is namespaced by the card that owns it (`<cardId>/<name>`), so two cards can
 * never collide on a name and a card's removal can be reasoned about by prefix.
 */
const KEY_NAME = /^[A-Za-z0-9._:-]{1,64}$/;

export const RoomStateKey = z
  .string()
  .max(120)
  .refine(
    (value) => {
      const slash = value.indexOf('/');
      if (slash <= 0 || slash === value.length - 1) return false;
      const cardId = value.slice(0, slash);
      return ObjectId.safeParse(cardId).success && KEY_NAME.test(value.slice(slash + 1));
    },
    { message: 'a state key is "<cardId>/<name>" with a 1-64 character name' },
  );
export type RoomStateKey = z.infer<typeof RoomStateKey>;

/** One key's value, who wrote it last and at which state sequence. */
export const StateEntry = z.strictObject({
  key: RoomStateKey,
  value: JsonValue,
  updatedBy: ActorIdentity,
  updatedAt: IsoDateTime,
  /** The room's state counter after this write; strictly increasing per write. */
  stateSeq: z.number().int().min(1),
});
export type StateEntry = z.infer<typeof StateEntry>;

/**
 * The whole live state of one room. `stateSeq` is the room's own counter, separate
 * from the broadcast sequence: a client that reconnects compares it to know whether
 * its copy is current, and the snapshot carries the whole thing so it never needs a
 * second round trip.
 */
export const RoomState = z.strictObject({
  stateSeq: z.number().int().min(0),
  entries: z.record(RoomStateKey, StateEntry),
});
export type RoomState = z.infer<typeof RoomState>;

export const EMPTY_ROOM_STATE: RoomState = { stateSeq: 0, entries: {} };

/** How much one room's live state may hold, and how many keys one patch may touch. */
export const STATE_LIMITS = {
  /** Serialized bytes of every value in one room. */
  roomBytes: 64 * 1024,
  /** Serialized bytes of one value. */
  valueBytes: 8 * 1024,
  /** Keys one patch may set or remove. */
  patchKeys: 32,
} as const;

/** One patch: keys are card-local names, resolved against `cardId`. */
export const StatePatch = z.strictObject({
  cardId: ObjectId,
  /**
   * `null` removes the key. A stored JSON `null` would be indistinguishable from a
   * removal in the same patch, so null is the removal and a value that needs to be
   * null is stored as `{ "null": true }` by the caller that needs it.
   */
  patch: z.record(z.string().regex(KEY_NAME).max(64), JsonValue.nullable()),
});
export type StatePatch = z.infer<typeof StatePatch>;

/** The state as the room reads it: the counter and every entry, or one card's slice. */
export const RoomStateResponse = z.strictObject({
  roomId: z.string().min(1),
  state: RoomState,
});
export type RoomStateResponse = z.infer<typeof RoomStateResponse>;
