'use client';

import { useEffect, useRef, type RefObject } from 'react';
import type { Camera } from '../BentoGrid.types';
import { depthTuning } from './depthTuning';
import { screenToCanvas } from './useViewport';

/** Degrees of lean per 1000 px/s of pan (at depthTuning.lean = 1), and the most it leans. */
const LEAN_PER_SPEED = 1.6;
const MAX_LEAN = 5;
/** Per-second easing rate for the tilt and the light (higher is snappier). */
const TILT_RESPONSE = 6;
const LIGHT_RESPONSE = 14;

interface Size {
  width: number;
  height: number;
}

/**
 * Depth mode: a lamp follows the pointer and the tray tilts a few degrees
 * toward it. Nothing re-renders; each frame writes CSS variables that the
 * `.depth-*` rules in globals.css read.
 *
 * - On `root`: `--px`/`--py` (the lamp in screen px, for the walls' glow) and
 *   `--tilt-x`/`--tilt-y` (degrees).
 * - On `board`: `--lx`/`--ly`, the lamp in canvas units, so every card can
 *   work out its own shading from its centre (`--cx`/`--cy`).
 */
export function useBoardDepth({
  enabled,
  rootRef,
  boardRef,
  camera,
  windowSize,
}: {
  enabled: boolean;
  rootRef: RefObject<HTMLElement | null>;
  boardRef: RefObject<HTMLElement | null>;
  camera: Camera;
  windowSize: Size;
}) {
  // The loop reads the latest camera and window without restarting.
  const view = useRef({ camera, windowSize });
  useEffect(() => {
    view.current = { camera, windowSize };
  });

  useEffect(() => {
    if (!enabled) return;
    const root = rootRef.current;
    const board = boardRef.current;
    if (!root || !board) return;

    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    // The lamp starts a little above centre, over the home group, until the pointer moves.
    const target = { x: window.innerWidth / 2, y: window.innerHeight * 0.4 };
    const lamp = { ...target };
    const tilt = { x: 0, y: 0 };
    // The pan's speed in screen px/s, smoothed, for the lean.
    const pan = { x: 0, y: 0 };
    let lastCamera = { ...view.current.camera };
    const written = { px: NaN, py: NaN, lx: NaN, ly: NaN, tx: NaN, ty: NaN };

    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      target.x = event.clientX;
      target.y = event.clientY;
    };
    window.addEventListener('pointermove', onMove, { passive: true });

    let last = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const { camera: cam, windowSize: size } = view.current;

      const lightEase = 1 - Math.exp(-LIGHT_RESPONSE * dt);
      lamp.x += (target.x - lamp.x) * lightEase;
      lamp.y += (target.y - lamp.y) * lightEase;

      // While it's panned the tray leans into the motion, like a tray slid across a table.
      if (dt > 0) {
        const vx = ((cam.x - lastCamera.x) * cam.zoom) / dt;
        const vy = ((cam.y - lastCamera.y) * cam.zoom) / dt;
        const panEase = 1 - Math.exp(-10 * dt);
        pan.x += (vx - pan.x) * panEase;
        pan.y += (vy - pan.y) * panEase;
      }
      lastCamera = { ...cam };
      const lean = (speed: number) =>
        Math.max(-MAX_LEAN, Math.min(MAX_LEAN, (speed / 1000) * LEAN_PER_SPEED * depthTuning.lean));

      // Tilt toward the pointer: the side it's on dips away, like pressing on a tray.
      const nx = Math.max(-1, Math.min(1, (target.x / size.width) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, (target.y / size.height) * 2 - 1));
      const goal = still.matches
        ? { x: 0, y: 0 }
        : { x: -ny * depthTuning.tilt - lean(pan.y), y: nx * depthTuning.tilt + lean(pan.x) };
      const tiltEase = 1 - Math.exp(-TILT_RESPONSE * dt);
      tilt.x += (goal.x - tilt.x) * tiltEase;
      tilt.y += (goal.y - tilt.y) * tiltEase;

      const light = screenToCanvas(lamp.x, lamp.y, cam, size);
      const next = {
        px: Math.round(lamp.x),
        py: Math.round(lamp.y),
        lx: Math.round(light.x),
        ly: Math.round(light.y),
        tx: Math.round(tilt.x * 100) / 100,
        ty: Math.round(tilt.y * 100) / 100,
      };
      // Only write what changed, so a still pointer over a still board costs nothing.
      if (next.px !== written.px || next.py !== written.py) {
        root.style.setProperty('--px', `${next.px}px`);
        root.style.setProperty('--py', `${next.py}px`);
      }
      if (next.lx !== written.lx || next.ly !== written.ly) {
        board.style.setProperty('--lx', String(next.lx));
        board.style.setProperty('--ly', String(next.ly));
      }
      if (next.tx !== written.tx || next.ty !== written.ty) {
        root.style.setProperty('--tilt-x', `${next.tx}deg`);
        root.style.setProperty('--tilt-y', `${next.ty}deg`);
      }
      Object.assign(written, next);
      frame = requestAnimationFrame(step);
    });

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onMove);
    };
  }, [enabled, rootRef, boardRef]);
}
