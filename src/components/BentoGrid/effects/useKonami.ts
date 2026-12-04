'use client';

import { useEffect, useState } from 'react';

/**
 * ↑ ↑ ↓ ↓ ← → ← → B A toggles blueprint mode: `.blueprint` on <html>. The liquid crossfades to a navy
 * drafting sheet (grid, contour lines, outlined cards) and the cards print as cyanotypes (globals.css).
 * Returns how many times it's been toggled, so the caller can show a toast.
 */

const CODE = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];

export function useKonami(): { on: boolean; toggles: number } {
  const [state, setState] = useState({ on: false, toggles: 0 });

  useEffect(() => {
    let at = 0;
    const onKey = (e: KeyboardEvent) => {
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      at = key === CODE[at] ? at + 1 : key === CODE[0] ? 1 : 0;
      if (at < CODE.length) return;
      at = 0;
      setState((s) => ({ on: !s.on, toggles: s.toggles + 1 }));
    };
    // Capture: the board's own arrow-key handling mustn't swallow the sequence.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('blueprint', state.on);
    return () => document.documentElement.classList.remove('blueprint');
  }, [state.on]);

  return state;
}
