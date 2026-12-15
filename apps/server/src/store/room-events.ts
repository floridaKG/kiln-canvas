/**
 * Which object a broadcast event was about.
 *
 * `read_room(since=<seq>)` answers "what changed after the sequence I last saw",
 * and the room sequence itself is a broadcast counter: nothing in the store maps
 * a sequence back to a card. This module is the one place that knows how to read
 * the object out of an event, so the index the hub writes and the query the read
 * path runs cannot drift apart.
 *
 * An event with no single object (a snapshot, a presence change, a loop update, an
 * error) records `null` and therefore filters nothing out: only a card-scoped event
 * can make a card count as changed.
 */

import type { ObjectId, WsServerEvent } from '@kiln/protocol';

export function eventObjectId(event: WsServerEvent): ObjectId | null {
  switch (event.type) {
    case 'server.cardDelta': {
      const { delta } = event;
      switch (delta.op) {
        case 'upsert':
          return delta.card.id;
        case 'move':
        case 'remove':
          return delta.objectId;
        case 'stale':
          return delta.record.objectId;
      }
    }
    case 'server.revisionLanded':
      return event.revision.objectId;
    case 'server.proposalCreated':
      return event.proposal.objectId;
    case 'server.commentPinned':
      return event.comment.anchor.objectId;
    case 'server.checkRunRecorded':
      return event.run.objectId;
    case 'server.session':
    case 'server.snapshot':
    case 'server.presence':
    case 'server.trialRecorded':
    case 'server.variantCreated':
    case 'server.loopUpdated':
    case 'server.error':
      return null;
  }
}
