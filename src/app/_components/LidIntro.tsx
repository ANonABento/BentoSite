'use client';

import { useEffect, useState } from 'react';

/*
 * The lid: the board opens under a closed bento lid, which lifts and slides
 * away while the slabs drop into their compartments, rippling out from the
 * middle of the screen. No click, under a second. Skipped for deep links and
 * reduced motion. Needs the board's depth mode (it moves `.depth-slab`s).
 */

/** When the lid starts to slide off, and how long the slabs take to land. */
const LIFT_MS = 140;
const SLIDE_MS = 620;
const DROP_START_MS = 220;
const STAGGER_MS = 260;
const DROP_MS = 460;

function shouldOpen(): boolean {
  if (new URLSearchParams(window.location.search).has('project')) return false;
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function LidIntro({ name }: { name: string }) {
  const [phase, setPhase] = useState<'closed' | 'opening' | 'gone'>(() => (shouldOpen() ? 'closed' : 'gone'));

  useEffect(() => {
    if (phase !== 'closed') return;
    const root = document.documentElement;
    root.classList.add('lid-pending');
    let frame = 0;
    let tries = 0;
    const timers: number[] = [];

    // Cards mount a frame or two after the board measures itself; wait for them.
    const open = () => {
      const slabs = Array.from(document.querySelectorAll<HTMLElement>('.depth-slab'));
      if (!slabs.length && ++tries < 30) {
        frame = requestAnimationFrame(open);
        return;
      }
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2;
      const reach = Math.hypot(cx, cy);
      for (const slab of slabs) {
        const r = slab.getBoundingClientRect();
        const d = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy);
        slab.style.setProperty('--drop-delay', `${DROP_START_MS + Math.round(Math.min(d / reach, 1) * STAGGER_MS)}ms`);
      }
      root.classList.replace('lid-pending', 'lid-opening');
      setPhase('opening');
      timers.push(
        window.setTimeout(() => {
          root.classList.remove('lid-opening');
          for (const slab of slabs) slab.style.removeProperty('--drop-delay');
          setPhase('gone');
        }, Math.max(LIFT_MS + SLIDE_MS, DROP_START_MS + STAGGER_MS + DROP_MS) + 60),
      );
    };
    frame = requestAnimationFrame(open);

    return () => {
      cancelAnimationFrame(frame);
      timers.forEach(window.clearTimeout);
      root.classList.remove('lid-pending', 'lid-opening');
    };
  }, [phase]);

  if (phase === 'gone') return null;
  return (
    <div aria-hidden className="depth-lens pointer-events-none fixed inset-0 z-30">
      <div className={`lid ${phase === 'opening' ? 'lid-off' : ''}`}>
        <div className="lid-rim" />
        <div className="lid-seal">
          <span className="wordmark text-[clamp(2.5rem,7vw,5.5rem)]">bentOS</span>
          <span className="font-crt text-xl tracking-[0.3em] text-ash">{name.toLowerCase()}</span>
        </div>
      </div>
    </div>
  );
}
