import { createContext, useContext } from 'react';
import type { JsonValue } from '@kiln/protocol';
import type { SemanticZoomTier } from './projection';

/** Coarse zoom tier shared by every node, so semantic zoom is one render pass. */
export const SemanticZoomContext = createContext<{ tier: SemanticZoomTier; zoom: number }>({
  tier: 'near',
  zoom: 1,
});

export function useSemanticZoom() {
  return useContext(SemanticZoomContext);
}

/**
 * Room intents a node may raise; wired to the store in the canvas shell.
 */
export interface RoomActions {
  pinComment(
    cardId: string,
    x: number,
    y: number,
    body: string,
    selector?: string | null,
  ): void;
  moveCard(cardId: string, x: number, y: number): void;
  focusCard(cardId: string): void;
  /**
   * One click on a stale card. The canvas resolves which upstream revision moved
   * and posts the ripple; the node only knows it was clicked.
   */
  rippleForward(cardId: string): void;
  /**
   * Proposes a pin comment back to the brief and tasks cards that drove the
   * prototype, with the comment quoted as the reason.
   */
  rippleBackFromComment(commentId: string): void;
  /**
   * Writes one card's live state. A prototype's control calls this through the
   * sandbox bridge; `null` removes the key. Resolves when the room accepted it, and
   * rejects with a message safe to show when it did not.
   */
  writeState(cardId: string, name: string, value: JsonValue | null): Promise<void>;
  /** Whether this tab may write state at all; a read-only tab still reads. */
  canWriteState(): boolean;
}

export const RoomActionsContext = createContext<RoomActions>({
  pinComment: () => {},
  moveCard: () => {},
  focusCard: () => {},
  rippleForward: () => {},
  rippleBackFromComment: () => {},
  // A missing provider must refuse, not pretend: a write that silently no-ops is
  // how a prototype's control looks broken with nothing in the console.
  writeState: async () => {
    throw new Error('this tab cannot write room state');
  },
  canWriteState: () => false,
});

export function useRoomActions(): RoomActions {
  return useContext(RoomActionsContext);
}
