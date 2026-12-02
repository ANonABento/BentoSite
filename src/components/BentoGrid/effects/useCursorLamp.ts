'use client';

import { useEffect, type RefObject } from 'react';

/** The lamp's reach on screen (px), how quickly it follows the pointer, and how fast the lights ripple on. */
const LAMP = { radius: 420, follow: 0.16, ripplePxPerMs: 2.2, rippleMaxMs: 650 } as const;

/**
 * The spotlight as a lamp: each unlit card carries a dark overlay
 * (`[data-lamp]`, drawn by DesktopCardLayer) whose radial hole sits under
 * the pointer, so the cursor warms whatever it passes over. The lamp trails
 * the pointer slightly. Each overlay also gets `--ld`, a transition delay by
 * its distance from the lamp, so when the board lights up the lights come on
 * in a ripple outward from the cursor.
 *
 * Writes CSS variables straight to the overlays (no React renders): every
 * frame it reads all the rects, then writes, so layout is computed once.
 */
export function useCursorLamp(rootRef: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const root = rootRef.current;
    if (!active || !root) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const target = { x: -10000, y: -10000 };
    const lamp = { x: -10000, y: -10000 };
    let seen = false;

    const onMove = (e: PointerEvent) => {
      target.x = e.clientX;
      target.y = e.clientY;
      if (!seen || reduced) {
        lamp.x = target.x;
        lamp.y = target.y;
        seen = true;
      }
    };
    window.addEventListener('pointermove', onMove, { passive: true });

    let frame = requestAnimationFrame(function tick() {
      frame = requestAnimationFrame(tick);
      lamp.x += (target.x - lamp.x) * LAMP.follow;
      lamp.y += (target.y - lamp.y) * LAMP.follow;
      const overlays = root.querySelectorAll<HTMLElement>('[data-lamp]');
      const rects = Array.from(overlays, (el) => el.getBoundingClientRect());
      overlays.forEach((el, i) => {
        const r = rects[i];
        // The overlay is laid out unscaled inside the camera transform; its gradient works in those px.
        const k = r.width > 0 ? el.offsetWidth / r.width : 1;
        el.style.setProperty('--lx', `${(lamp.x - r.left) * k}px`);
        el.style.setProperty('--ly', `${(lamp.y - r.top) * k}px`);
        el.style.setProperty('--lr', `${LAMP.radius * k}px`);
        const dist = Math.hypot(lamp.x - (r.left + r.width / 2), lamp.y - (r.top + r.height / 2));
        el.style.setProperty('--ld', `${Math.min(LAMP.rippleMaxMs, dist / LAMP.ripplePxPerMs)}ms`);
      });
    });

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
    };
  }, [rootRef, active]);
}
