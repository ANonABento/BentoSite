'use client';

import { useEffect, useRef, type RefObject } from 'react';
import { runInk } from './inkField';
import type { Camera, Rect } from '../BentoGrid.types';

/*
 * The walls under the tray. Cards cover it; only the seams between them show it. The pointer
 * stirs purple ink into it, which routes around the cards (inkField.ts); cards the filter dims
 * open up to it. While the ink runs, <html> carries data-board-ink, so dimmed cards fade to faint
 * ghosts over it. Without WebGL2 the walls are the flat base colour.
 */
export function BoardField({ cameraRef, solidsRef }: { cameraRef: RefObject<Camera>; solidsRef?: RefObject<Rect[] | null> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const stop = runInk(canvas, cameraRef, solidsRef);
    if (!stop) return;
    const root = document.documentElement;
    root.dataset.boardInk = '';
    return () => {
      stop();
      delete root.dataset.boardInk;
    };
  }, [cameraRef, solidsRef]);

  return <canvas ref={canvasRef} aria-hidden className="board-field pointer-events-none absolute inset-0 h-full w-full bg-[#221538]" />;
}
