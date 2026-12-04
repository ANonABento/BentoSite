'use client';

import { useEffect, type RefObject } from 'react';

/**
 * The card under the pointer tilts toward it, like a tile floating on the liquid, with a glare that follows
 * the pointer across its face. One listener on the board; writes CSS variables on the card's shell
 * (`--tilt-x`, `--tilt-y`, `--glare-x`, `--glare-y`) and marks it `data-tilt`; globals.css does the rest.
 * Any press flattens it first, so the viewfinder's morph measures the card square.
 */

const MAX_DEG = 5;

export function useCardTilt(rootRef: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const root = rootRef.current;
    if (!root || !active) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let current: HTMLElement | null = null;

    const release = () => {
      if (!current) return;
      current.removeAttribute('data-tilt');
      current.style.removeProperty('--tilt-x');
      current.style.removeProperty('--tilt-y');
      current = null;
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.buttons) return release();
      const cell = (e.target as Element | null)?.closest?.<HTMLElement>('[data-bento-cell]') ?? null;
      if (cell !== current) {
        release();
        current = cell;
        if (cell) cell.setAttribute('data-tilt', '');
      }
      if (!cell) return;
      const r = cell.getBoundingClientRect();
      const u = (e.clientX - r.left) / r.width;
      const v = (e.clientY - r.top) / r.height;
      // Smaller tilt for big cards: the far edge would swing a long way.
      const k = MAX_DEG * Math.min(1, 380 / Math.max(r.width, r.height));
      cell.style.setProperty('--tilt-x', `${((0.5 - v) * 2 * k).toFixed(2)}deg`);
      cell.style.setProperty('--tilt-y', `${((u - 0.5) * 2 * k).toFixed(2)}deg`);
      cell.style.setProperty('--glare-x', `${(u * 100).toFixed(1)}%`);
      cell.style.setProperty('--glare-y', `${(v * 100).toFixed(1)}%`);
    };

    root.addEventListener('pointermove', onMove, { passive: true });
    root.addEventListener('pointerdown', release, { passive: true });
    root.addEventListener('pointerleave', release);
    return () => {
      release();
      root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerdown', release);
      root.removeEventListener('pointerleave', release);
    };
  }, [rootRef, active]);
}
