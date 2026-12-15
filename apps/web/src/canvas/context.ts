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

/** Room intents a node may raise; wired to the store in the canvas shell. */
export interface RoomActions {
  pinComment(cardId: string, x: number, y: number, body: string): void;
  moveCard(cardId: string, x: number, y: number): void;
  focusCard(cardId: string): void;
}

export const RoomActionsContext = createContext<RoomActions>({
  pinComment: () => {},
  moveCard: () => {},
  focusCard: () => {},
});

export function useRoomActions(): RoomActions {
  return useContext(RoomActionsContext);
}
