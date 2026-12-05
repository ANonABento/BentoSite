'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { runFluid } from './fluidField';
import { DEFAULT_PARAMS, DEFAULT_STYLE, DROPS, FIELD_STYLES, styleSource, type FieldParams } from './fieldStyles';
import type { Camera, Rect } from '../BentoGrid.types';

/*
 * The lacquer under the tray. Cards cover it; only the walls between them
 * show it. Three currents cross the whole board, meandering and drifting, so
 * every seam has a thread in it rather than a few bright pockets and a lot of
 * flat colour. Locked to the camera. The threads swell as they travel, lean
 * with a pan, and get shoved aside by the pointer. Reduced motion draws one still.
 */

const VERT = `
attribute vec2 aPos;
void main() {
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;


/**
 * Backing-store pixels per CSS pixel. The field is soft noise, so half of a retina screen's density looks the
 * same and shades a quarter of the pixels.
 */
const MAX_DENSITY = 1;

function compile(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[BoardField]', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function initialStyle() {
  if (typeof window === 'undefined') return DEFAULT_STYLE;
  const fromUrl = new URLSearchParams(window.location.search).get('bg');
  const id = fromUrl ?? window.localStorage.getItem('bg-style') ?? DEFAULT_STYLE;
  return FIELD_STYLES.some((s) => s.id === id) ? id : DEFAULT_STYLE;
}

function initialParams(): FieldParams {
  try {
    return { ...DEFAULT_PARAMS, ...JSON.parse(window.localStorage.getItem('bg-params') ?? '{}') };
  } catch {
    return DEFAULT_PARAMS;
  }
}

const SLIDERS: { key: keyof FieldParams; label: string; lo: string; hi: string }[] = [
  { key: 'tempo', label: 'Tempo', lo: 'ink', hi: 'mercury' },
  { key: 'reach', label: 'Reach', lo: '1 card', hi: '2 cards' },
  { key: 'ambient', label: 'Ambient', lo: 'still', hi: 'breathing' },
];

function StylePicker({
  value,
  onChange,
  params,
  onParams,
}: {
  value: string;
  onChange: (id: string) => void;
  params: FieldParams;
  onParams: (p: FieldParams) => void;
}) {
  const current = FIELD_STYLES.find((s) => s.id === value);
  return createPortal(
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      style={{ position: 'fixed', left: 16, bottom: 16, zIndex: 9999, width: 260 }}
      className="rounded-xl border border-white/10 bg-black/75 p-3 text-xs text-[#f2ece2] backdrop-blur"
    >
      <div className="mb-2 font-crt text-sm tracking-wide text-[#a78bfa]">BACKGROUND</div>
      <div className="grid grid-cols-3 gap-1">
        {FIELD_STYLES.map((s, i) => (
          <button
            key={s.id}
            type="button"
            onClick={() => onChange(s.id)}
            className={`rounded-md px-1.5 py-1 text-left leading-tight transition-colors ${
              s.id === value ? 'bg-[#a78bfa] text-black' : 'bg-white/5 hover:bg-white/15'
            }`}
          >
            <span className="opacity-50">{i + 1}</span> {s.name}
          </button>
        ))}
      </div>
      {current && <p className="mt-2 leading-snug text-[#a39a90]">{current.note}</p>}
      <div className="mt-3 space-y-2">
        {SLIDERS.map((sl) => (
          <label key={sl.key} className="block">
            <div className="flex justify-between text-[#a39a90]">
              <span className="text-[#f2ece2]">{sl.label}</span>
              <span>
                {sl.lo} · {sl.hi}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={params[sl.key]}
              onChange={(e) => onParams({ ...params, [sl.key]: Number(e.target.value) })}
              className="w-full accent-[#a78bfa]"
            />
          </label>
        ))}
      </div>
    </div>,
    document.body,
  );
}

export function BoardField({ cameraRef, solidsRef }: { cameraRef: RefObject<Camera>; solidsRef?: RefObject<Rect[] | null> }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [style, setStyle] = useState(DEFAULT_STYLE);
  const [mounted, setMounted] = useState(false);
  const [params, setParams] = useState(DEFAULT_PARAMS);
  const paramsRef = useRef(DEFAULT_PARAMS);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the URL/localStorage after hydration
    setStyle(initialStyle());
    const p = initialParams();
    setParams(p);
    paramsRef.current = p;
    setMounted(true);
  }, []);
  const tune = (p: FieldParams) => {
    setParams(p);
    paramsRef.current = p;
    window.localStorage.setItem('bg-params', JSON.stringify(p));
  };
  const pick = (id: string) => {
    setStyle(id);
    window.localStorage.setItem('bg-style', id);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return;
      const n = Number(e.key);
      if (n >= 1 && n <= FIELD_STYLES.length) {
        const id = FIELD_STYLES[n - 1].id;
        setStyle(id);
        window.localStorage.setItem('bg-style', id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const sim = FIELD_STYLES.find((s) => s.id === style)?.sim;
    if (sim) document.documentElement.dataset.bgSim = sim;
    else delete document.documentElement.dataset.bgSim;
    if (sim) {
      const stop = runFluid(canvas, cameraRef, paramsRef, sim, solidsRef);
      if (stop) return stop;
    }
    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
    if (!gl) return;
    gl.getExtension('OES_standard_derivatives');

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, styleSource(sim ? 'channels' : style));
    if (!vs || !fs) return;
    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const uCss = gl.getUniformLocation(program, 'uCss');
    const uDpr = gl.getUniformLocation(program, 'uDpr');
    const uCam = gl.getUniformLocation(program, 'uCam');
    const uZoom = gl.getUniformLocation(program, 'uZoom');
    const uTime = gl.getUniformLocation(program, 'uTime');
    const uPointer = gl.getUniformLocation(program, 'uPointer');
    const uPoint = gl.getUniformLocation(program, 'uPoint');
    const uMotion = gl.getUniformLocation(program, 'uMotion');
    const uVel = gl.getUniformLocation(program, 'uVel');
    const uDrops = gl.getUniformLocation(program, 'uDrops');
    const uTempo = gl.getUniformLocation(program, 'uTempo');
    const uReach = gl.getUniformLocation(program, 'uReach');
    const uAmbient = gl.getUniformLocation(program, 'uAmbient');

    // Ripples the pointer drops into the board: x, y (board units), start (s), strength.
    const drops = new Float32Array(DROPS * 4);
    let nextDrop = 0;
    const last = { x: 0, y: 0, at: 0, seen: false };
    const addDrop = (sx: number, sy: number, strength: number) => {
      const cam = cameraRef.current;
      if (!cam) return;
      const zoom = Math.max(cam.zoom, 0.001);
      const i = nextDrop * 4;
      drops[i] = (sx - canvas.clientWidth / 2) / zoom - cam.x;
      drops[i + 1] = (sy - canvas.clientHeight / 2) / zoom - cam.y;
      drops[i + 2] = performance.now() / 1000;
      drops[i + 3] = strength;
      nextDrop = (nextDrop + 1) % DROPS;
    };

    const pointer = { x: 0, y: 0, px: 0, py: 0, seen: false, target: 0, amt: 0 };
    const motion = { v: 0, vx: 0, vy: 0, cam: null as Camera | null, at: 0 };
    let raf = 0;
    let hold = 0;
    let lastDraw = 0;
    let stopped = false;

    const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_DENSITY);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const bw = Math.max(1, Math.round(w * dpr));
      const bh = Math.max(1, Math.round(h * dpr));
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
    };

    const draw = (now: number) => {
      resize();
      const cam = cameraRef.current;
      if (!cam || canvas.clientWidth < 1) return;
      const dt = motion.at ? Math.max(0.016, (now - motion.at) / 1000) : 0.016;
      motion.at = now;
      if (motion.cam) {
        const sx = ((cam.x - motion.cam.x) * cam.zoom) / dt;
        const sy = ((cam.y - motion.cam.y) * cam.zoom) / dt;
        const speed = Math.hypot(sx, sy) + (Math.abs(cam.zoom - motion.cam.zoom) * 700) / dt;
        const target = Math.min(1, Math.max(0, (speed - 40) / 700));
        motion.v += (target - motion.v) * 0.18;
        // At rest this falls back to zero, so the current isn't left shifted.
        const follow = speed > 30 ? 0.22 : 0.55;
        motion.vx += ((speed > 30 ? sx : 0) - motion.vx) * follow;
        motion.vy += ((speed > 30 ? sy : 0) - motion.vy) * follow;
      }
      motion.cam = { x: cam.x, y: cam.y, zoom: cam.zoom };
      pointer.amt += (pointer.target - pointer.amt) * 0.12;
      // The shove trails the cursor a little, so a flick carries the current with it.
      pointer.px += (pointer.x - pointer.px) * 0.22;
      pointer.py += (pointer.y - pointer.py) * 0.22;

      gl.useProgram(program);
      gl.uniform2f(uCss, canvas.clientWidth, canvas.clientHeight);
      gl.uniform1f(uDpr, canvas.width / canvas.clientWidth);
      gl.uniform2f(uCam, cam.x, cam.y);
      gl.uniform1f(uZoom, cam.zoom);
      gl.uniform1f(uTime, now / 1000);
      gl.uniform2f(uPointer, pointer.px, pointer.py);
      gl.uniform1f(uPoint, pointer.amt);
      gl.uniform1f(uMotion, motion.v);
      gl.uniform2f(uVel, motion.vx, motion.vy);
      gl.uniform4fv(uDrops, drops);
      gl.uniform1f(uTempo, paramsRef.current.tempo);
      gl.uniform1f(uReach, paramsRef.current.reach);
      gl.uniform1f(uAmbient, paramsRef.current.ambient);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    const loop = (now: number) => {
      if (stopped) return;
      if (document.hidden) {
        hold = window.setTimeout(() => {
          raf = requestAnimationFrame(loop);
        }, 400);
        return;
      }
      // Under the viewfinder the field is hidden behind a blurred backdrop, which would re-blur every frame it moves.
      if (now - lastDraw > 30 && !document.querySelector('[aria-modal="true"]')) {
        draw(now);
        lastDraw = now;
      }
      raf = requestAnimationFrame(loop);
    };

    const onMove = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      pointer.x = event.clientX - rect.left;
      pointer.y = event.clientY - rect.top;
      if (!pointer.seen) {
        pointer.px = pointer.x;
        pointer.py = pointer.y;
        pointer.seen = true;
      }
      pointer.target = rect.width > 0 && pointer.x >= 0 && pointer.y >= 0 && pointer.x <= rect.width && pointer.y <= rect.height ? 1 : 0;
      // A drop every so often while the pointer moves; a faster pointer drops harder ones.
      const now = performance.now();
      const moved = Math.hypot(pointer.x - last.x, pointer.y - last.y);
      if (pointer.target && (!last.seen || (moved > 44 && now - last.at > 85))) {
        const speed = last.seen ? moved / Math.max(16, now - last.at) : 0;
        addDrop(pointer.x, pointer.y, Math.min(1, 0.6 + speed * 0.3));
        last.x = pointer.x;
        last.y = pointer.y;
        last.at = now;
        last.seen = true;
      }
    };
    const onDown = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect();
      addDrop(event.clientX - rect.left, event.clientY - rect.top, 1.8);
    };
    const onLeave = () => {
      pointer.target = 0;
    };

    const stopLoop = () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(hold);
      raf = 0;
      hold = 0;
    };

    const start = () => {
      stopLoop();
      if (reducedQuery.matches) {
        pointer.target = 0;
        pointer.amt = 0;
        draw(8000);
        return;
      }
      raf = requestAnimationFrame(loop);
    };

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerdown', onDown, { passive: true });
    document.addEventListener('pointerleave', onLeave);
    reducedQuery.addEventListener('change', start);
    const observer = new ResizeObserver(() => {
      if (reducedQuery.matches) draw(8000);
    });
    observer.observe(canvas);
    start();

    return () => {
      stopped = true;
      stopLoop();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerdown', onDown);
      document.removeEventListener('pointerleave', onLeave);
      reducedQuery.removeEventListener('change', start);
      observer.disconnect();
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteBuffer(buffer);
    };
  }, [cameraRef, style, solidsRef]);

  return (
    <>
      <canvas key={style} ref={canvasRef} aria-hidden className="board-field pointer-events-none absolute inset-0 h-full w-full" />
      {mounted && <StylePicker value={style} onChange={pick} params={params} onParams={tune} />}
    </>
  );
}
