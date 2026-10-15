'use client';

import { createContext, useContext } from 'react';

/**
 * Depth mode (the board's `depth` prop): cards are slabs in a lit, tilting
 * tray. BaseCard reads this to add the slab's lamp shading and cast shadow.
 */
export const BoardDepthContext = createContext(false);

export function useBoardDepthMode(): boolean {
  return useContext(BoardDepthContext);
}
