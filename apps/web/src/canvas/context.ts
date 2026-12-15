import { createContext, useContext } from 'react';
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
  pinComment(cardId: string, x: number, y: number, body: string): void;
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
}

export const RoomActionsContext = createContext<RoomActions>({
  pinComment: () => {},
  moveCard: () => {},
  focusCard: () => {},
  rippleForward: () => {},
  rippleBackFromComment: () => {},
});

export function useRoomActions(): RoomActions {
  return useContext(RoomActionsContext);
}
