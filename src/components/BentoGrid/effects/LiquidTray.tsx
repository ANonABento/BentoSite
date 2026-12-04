'use client';

/**
 * LiquidTray — the cards float on a lit liquid (the walls between them).
 *
 * One WebGL2 canvas under the card layer. A stable-fluids sim (fluidShaders) carries velocity and ink; the
 * display pass (liquidShaders.LIQUID) draws the violet current stirred by that velocity, lit from the pointer,
 * with every visible card standing in it: shadows cast away from the light, a meniscus on each edge, the card's
 * category hue glowing into the liquid around it. The card under the pointer lifts, so its shadow spreads.
 *
 * Hovering a card washes its hue into the seams around it; clicking one sends a ring of ink out from it; a fling
 * of the board sloshes the liquid. `.blueprint` on <html> (the Konami code) crossfades it to a blueprint, and
 * `boot` floods it in from the middle of the screen.
 *
 * Needs WebGL2 with float render targets; without them, or under reduced motion, the caller draws BoardField.
 */

import { useEffect, useRef, type RefObject } from 'react';
import type { Camera, CardData, CardPosition } from '../BentoGrid.types';
import { SEARCH_CARD_ID } from '../BentoGrid.constants';
import * as S from './fluidShaders';
import { CARD_FIELD, LIQUID, MAX_CARDS } from './liquidShaders';

const CONFIG = {
  simResolution: 128,
  dyeResolution: 384,
  densityDissipation: 0.9,
  velocityDissipation: 0.45,
  pressure: 0.8,
  pressureIterations: 14,
  curl: 14,
  /** Splat radius, in % of the short side (squared falloff in the shader). */
  splatRadius: 0.2,
  splatForce: 3200,
  /** Ink per pointer splat, scaled by pointer speed. */
  pointerInk: 0.035,
  /** Ink per splat when a card is entered, and on a click. */
  rimInk: 0.045,
  clickInk: 0.09,
  /** Board speed (px/frame) above which a pan pushes a current through the liquid. */
  currentThreshold: 5,
  /** Backing px per CSS px. The liquid is soft, so 1 is plenty on retina. */
  density: 1,
  /** The card field (distances, shadows, hue) is drawn at this fraction of the canvas: it's soft. */
  fieldScale: 0.25,
  /** How far off screen (CSS px) a card still counts: its shadow and glow reach into view. */
  cullMargin: 160,
  /** At rest the current only drifts: draw every this many ms (BoardField's cadence). Moving: every frame. */
  restFrameMs: 30,
  /** How long after the last input it counts as moving. */
  activeMs: 600,
  /** The boot flood, ms. */
  revealMs: 1500,
} as const;

/** Ink and glow when the pointer isn't over a project: the current's violet. */
const DEFAULT_HUE = '#a98bff';
const INTRO_HUE = '#e8823f';

type RGB = [number, number, number];

interface Slab {
  x: number;
  y: number;
  w: number;
  h: number;
  hue: RGB;
  lift: number;
  /** Lift it rests at: a card the filter keeps rises a little, so the category reads in the liquid. */
  rest: number;
}

export interface LiquidTrayProps {
  cameraRef: RefObject<Camera>;
  layouts: Map<string, CardPosition>;
  cardDataMap: Map<string, CardData>;
  /** Card ids the filter leaves out: their glow goes dark, and the ones it keeps rise. */
  dimmed: Set<string>;
  /** Card corner radius, board px. */
  radius: number;
  /** Flood in from the middle (the boot). */
  boot?: boolean;
  /** Called once if the browser can't run it, so the caller can draw the plain field instead. */
  onUnsupported?: () => void;
}

export function LiquidTray({ cameraRef, layouts, cardDataMap, dimmed, radius, boot = false, onUnsupported }: LiquidTrayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const slabsRef = useRef<Slab[]>([]);
  const propsRef = useRef({ radius, boot, onUnsupported });
  useEffect(() => {
    propsRef.current = { radius, boot, onUnsupported };
  });

  // The cards on the board, in board px, with their hue. Rebuilt only when the visible set changes.
  useEffect(() => {
    const root = getComputedStyle(document.documentElement);
    const hues = new Map<string, RGB>();
    const hueOf = (css: string) => {
      let rgb = hues.get(css);
      if (!rgb) {
        rgb = parseColor(css.startsWith('--') ? root.getPropertyValue(css).trim() || DEFAULT_HUE : css);
        hues.set(css, rgb);
      }
      return rgb;
    };
    const previous = new Map(slabsRef.current.map((s) => [`${s.x},${s.y}`, s.lift]));
    const slabs: Slab[] = [];
    const filtering = dimmed.size > 0;
    layouts.forEach((layout, id) => {
      if (id === SEARCH_CARD_ID) return;
      const data = cardDataMap.get(id) ?? cardDataMap.get(id.split('@')[0]);
      let hue: RGB;
      if (!data) hue = hueOf('#5a5450');
      else if (data.type === 'project' && data.category) hue = hueOf(`--cat-${slug(data.category)}`);
      else if (data.type === 'intro') hue = hueOf(INTRO_HUE);
      else hue = hueOf(DEFAULT_HUE);
      const out = dimmed.has(id) || dimmed.has(id.split('@')[0]);
      if (out) hue = scale(hue, 0.12);
      slabs.push({
        x: layout.x,
        y: layout.y,
        w: layout.width,
        h: layout.height,
        hue,
        lift: previous.get(`${layout.x},${layout.y}`) ?? 0,
        rest: filtering && !out && data?.type === 'project' ? 0.5 : 0,
      });
    });
    slabsRef.current = slabs;
  }, [layouts, cardDataMap, dimmed]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const sim = createSim(canvas);
    if (!sim) {
      canvas.style.display = 'none';
      propsRef.current.onUnsupported?.();
      return;
    }
    canvas.style.display = '';
    return startLoop(sim, canvas, cameraRef, slabsRef, propsRef);
  }, [cameraRef]);

  return <canvas ref={canvasRef} aria-hidden className="liquid-tray pointer-events-none absolute inset-0 h-full w-full" />;
}

// =============================================================================
// LOOP
// =============================================================================

function startLoop(
  sim: Sim,
  canvas: HTMLCanvasElement,
  cameraRef: RefObject<Camera>,
  slabsRef: RefObject<Slab[]>,
  propsRef: RefObject<{ radius: number; boot: boolean }>,
) {
  const violet = parseColor(DEFAULT_HUE);
  const pointer = { x: -1, y: -1, dx: 0, dy: 0, inside: false, moved: false };
  const light = { x: 0, y: 0, z: 0 };
  const motion = { v: 0, vx: 0, vy: 0 };
  let hovered: Slab | null = null;
  let blue = 0;
  const startedAt = performance.now();
  const boot = propsRef.current.boot;
  const cards = new Float32Array(MAX_CARDS * 2 * 4);

  const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
  const toWorld = (sx: number, sy: number) => {
    const cam = cameraRef.current;
    const { width, height } = size();
    return { x: (sx - width / 2) / cam.zoom - cam.x, y: (sy - height / 2) / cam.zoom - cam.y };
  };
  const toScreen = (wx: number, wy: number) => {
    const cam = cameraRef.current;
    const { width, height } = size();
    return { x: (wx + cam.x) * cam.zoom + width / 2, y: (wy + cam.y) * cam.zoom + height / 2 };
  };
  const slabAt = (sx: number, sy: number) => {
    const w = toWorld(sx, sy);
    return slabsRef.current.find((s) => w.x >= s.x && w.x <= s.x + s.w && w.y >= s.y && w.y <= s.y + s.h) ?? null;
  };

  /** Ink and a push around a card's edge: outward from its middle, `k` strong. */
  const ring = (s: Slab, ink: number, force: number, count: number) => {
    const { width, height } = size();
    const a = toScreen(s.x, s.y);
    const b = toScreen(s.x + s.w, s.y + s.h);
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    const hw = (b.x - a.x) / 2 + 6;
    const hh = (b.y - a.y) / 2 + 6;
    for (let i = 0; i < count; i++) {
      const t = (i / count) * Math.PI * 2;
      // A point on the rounded rectangle's outline, roughly: the circle squashed to the card's box.
      const ux = Math.cos(t);
      const uy = Math.sin(t);
      const k = 1 / Math.max(Math.abs(ux), Math.abs(uy));
      const px = cx + ux * k * hw;
      const py = cy + uy * k * hh;
      sim.splat(px / width, 1 - py / height, ux * force, -uy * force, scale(s.hue, ink), 1.4);
    }
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    const r = canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    if (pointer.inside) {
      pointer.dx += x - pointer.x;
      pointer.dy += y - pointer.y;
    } else {
      light.x = x;
      light.y = y;
    }
    pointer.x = x;
    pointer.y = y;
    pointer.inside = true;
    pointer.moved = true;
  };
  const onLeave = () => {
    pointer.inside = false;
  };
  const onClick = (e: MouseEvent) => {
    const r = canvas.getBoundingClientRect();
    const s = slabAt(e.clientX - r.left, e.clientY - r.top);
    if (s && (e.target as Element | null)?.closest?.('[data-bento-cell]')) ring(s, CONFIG.clickInk, 900, 16);
  };

  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('click', onClick, { passive: true });
  document.addEventListener('pointerleave', onLeave);

  let lastCam: Camera | null = null;
  let last = performance.now();
  let lastInput = performance.now();
  let frame = 0;

  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    if (document.hidden) return;
    // Under the viewfinder the liquid is behind a blurred backdrop; drawing it would re-blur every frame.
    if (document.querySelector('[aria-modal="true"]')) {
      last = now;
      return;
    }
    const cam = cameraRef.current;
    if (pointer.moved || hovered || (lastCam && (cam.x !== lastCam.x || cam.y !== lastCam.y || cam.zoom !== lastCam.zoom))) lastInput = now;
    const booting = boot && now - startedAt < CONFIG.revealMs;
    if (!booting && now - lastInput > CONFIG.activeMs && now - last < CONFIG.restFrameMs) return;
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    const { width, height } = size();
    if (width < 1) return;

    sim.resize(CONFIG.density);

    // The board's motion, in screen px this frame.
    let bdx = 0;
    let bdy = 0;
    if (lastCam) {
      bdx = (cam.x - lastCam.x) * cam.zoom;
      bdy = (cam.y - lastCam.y) * cam.zoom;
      const speed = Math.hypot(bdx, bdy) / Math.max(dt, 1e-3);
      const target = Math.min(1, Math.max(0, (speed - 40) / 700));
      motion.v += (target - motion.v) * 0.18;
      const follow = speed > 30 ? 0.22 : 0.55;
      motion.vx += ((speed > 30 ? bdx / dt : 0) - motion.vx) * follow;
      motion.vy += ((speed > 30 ? bdy / dt : 0) - motion.vy) * follow;
      // A zoom changes what a screen point is over: the ink and wake can't follow that, so let them go.
    }
    lastCam = { ...cam };

    // Hover: the card under the pointer lifts (eased), and entering one washes its hue around it.
    const over = pointer.inside ? slabAt(pointer.x, pointer.y) : null;
    if (over !== hovered) {
      hovered = over;
      if (over) ring(over, CONFIG.rimInk, 220, 10);
    }
    for (const s of slabsRef.current) {
      const target = s === hovered ? 1 : s.rest;
      s.lift += (target - s.lift) * (target ? 0.16 : 0.1);
    }

    // The pointer's wake.
    if (pointer.moved && (pointer.dx || pointer.dy)) {
      const speed = Math.min(1, Math.hypot(pointer.dx, pointer.dy) / 40);
      const hue = hovered?.hue ?? violet;
      sim.splat(
        pointer.x / width,
        1 - pointer.y / height,
        (pointer.dx / width) * CONFIG.splatForce,
        (-pointer.dy / height) * CONFIG.splatForce,
        scale(hue, CONFIG.pointerInk * speed),
        1,
      );
    }
    pointer.dx = pointer.dy = 0;
    pointer.moved = false;

    // A fling sloshes it: wide, inkless pushes along the pan.
    const boardSpeed = Math.hypot(bdx, bdy);
    if (boardSpeed > CONFIG.currentThreshold) {
      const k = Math.min(boardSpeed, 60) * 7;
      for (let i = 0; i < 2; i++) sim.splat(Math.random(), Math.random(), (bdx / boardSpeed) * k, (-bdy / boardSpeed) * k, [0, 0, 0], 6);
    }

    // The light trails the pointer and dims while it's away.
    light.x += (pointer.x - light.x) * 0.2;
    light.y += (pointer.y - light.y) * 0.2;
    light.z += ((pointer.inside ? 1 : 0) - light.z) * 0.06;
    const wantBlue = document.documentElement.classList.contains('blueprint') ? 1 : 0;
    blue += (wantBlue - blue) * 0.06;

    // The cards near the screen, packed for the shader: rect, then hue and lift.
    const a = toWorld(-CONFIG.cullMargin, -CONFIG.cullMargin);
    const b = toWorld(width + CONFIG.cullMargin, height + CONFIG.cullMargin);
    let count = 0;
    for (const s of slabsRef.current) {
      if (count >= MAX_CARDS) break;
      if (s.x > b.x || s.x + s.w < a.x || s.y > b.y || s.y + s.h < a.y) continue;
      cards.set([s.x, s.y, s.w, s.h], count * 4);
      cards.set([s.hue[0], s.hue[1], s.hue[2], s.lift], (MAX_CARDS + count) * 4);
      count++;
    }

    const reveal = boot ? Math.min(1, (now - startedAt) / CONFIG.revealMs) : 1;
    sim.step(dt, bdx / width, -bdy / height);
    sim.draw({
      cards,
      count,
      css: [width, height],
      cam: [cam.x, cam.y],
      zoom: cam.zoom,
      time: now / 1000,
      light: [light.x, light.y, light.z],
      motion: motion.v,
      vel: [motion.vx, motion.vy],
      radius: propsRef.current.radius,
      blue,
      reveal: easeOut(reveal),
    });
  };
  frame = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('click', onClick);
    document.removeEventListener('pointerleave', onLeave);
    sim.dispose();
  };
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;

function slug(category: string) {
  return category.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

function scale(c: RGB, k: number): RGB {
  return [c[0] * k, c[1] * k, c[2] * k];
}

function parseColor(css: string): RGB {
  const hex = css.replace('#', '').trim();
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex.slice(0, 6);
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return parseColor(DEFAULT_HUE);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

// =============================================================================
// SIM: WebGL2 stable fluids, plus the liquid display pass
// =============================================================================

interface DrawState {
  cards: Float32Array;
  count: number;
  css: [number, number];
  cam: [number, number];
  zoom: number;
  time: number;
  light: [number, number, number];
  motion: number;
  vel: [number, number];
  radius: number;
  blue: number;
  reveal: number;
}

interface Sim {
  resize(density: number): void;
  splat(x: number, y: number, dx: number, dy: number, color: RGB, radiusScale: number): void;
  step(dt: number, shiftX: number, shiftY: number): void;
  draw(state: DrawState): void;
  dispose(): void;
}

interface FBO {
  texture: WebGLTexture;
  fbo: WebGLFramebuffer;
  width: number;
  height: number;
  texelX: number;
  texelY: number;
  attach(unit: number): number;
}

interface DoubleFBO {
  read: FBO;
  write: FBO;
  swap(): void;
  texelX: number;
  texelY: number;
}

type Program = { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> };

function createSim(canvas: HTMLCanvasElement): Sim | null {
  const gl = canvas.getContext('webgl2', { alpha: false, depth: false, stencil: false, antialias: false, powerPreference: 'high-performance' });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;
  gl.getExtension('OES_texture_float_linear');

  const shaders: WebGLShader[] = [];
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
    shaders.push(s);
    return s;
  };
  let vertex: WebGLShader;
  const programs: Program[] = [];
  const program = (frag: string): Program => {
    const p = gl.createProgram()!;
    gl.attachShader(p, vertex);
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, frag));
    gl.bindAttribLocation(p, 0, 'aPosition');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
    const uniforms: Program['uniforms'] = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(p, i)!.name;
      uniforms[name] = gl.getUniformLocation(p, name);
    }
    const prog = { program: p, uniforms };
    programs.push(prog);
    return prog;
  };

  let P: Record<'splat' | 'advection' | 'divergence' | 'curl' | 'vorticity' | 'pressure' | 'gradient' | 'clear' | 'field' | 'liquid', Program>;
  try {
    vertex = compile(gl.VERTEX_SHADER, S.BASE_VERTEX);
    P = {
      splat: program(S.SPLAT),
      advection: program(S.ADVECTION),
      divergence: program(S.DIVERGENCE),
      curl: program(S.CURL),
      vorticity: program(S.VORTICITY),
      pressure: program(S.PRESSURE),
      gradient: program(S.GRADIENT_SUBTRACT),
      clear: program(S.CLEAR),
      field: program(CARD_FIELD),
      liquid: program(LIQUID),
    };
  } catch (error) {
    if (process.env.NODE_ENV !== 'production') console.warn('LiquidTray: shaders failed, falling back to the plain field.', error);
    return null;
  }

  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(0);

  // The cards: MAX_CARDS x 2 floats, read with texelFetch (no filtering needed).
  const cardTex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, cardTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, MAX_CARDS, 2, 0, gl.RGBA, gl.FLOAT, null);

  const blit = (target: FBO | null) => {
    if (target) {
      gl.viewport(0, 0, target.width, target.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    } else {
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
  };

  const fbos: FBO[] = [];
  const createFBO = (w: number, h: number): FBO => {
    gl.activeTexture(gl.TEXTURE0);
    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const f: FBO = {
      texture,
      fbo,
      width: w,
      height: h,
      texelX: 1 / w,
      texelY: 1 / h,
      attach(unit) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        return unit;
      },
    };
    fbos.push(f);
    return f;
  };
  const createDouble = (w: number, h: number): DoubleFBO => {
    let a = createFBO(w, h);
    let b = createFBO(w, h);
    return {
      texelX: 1 / w,
      texelY: 1 / h,
      get read() {
        return a;
      },
      get write() {
        return b;
      },
      swap() {
        [a, b] = [b, a];
      },
    };
  };
  const freeAll = () => {
    for (const f of fbos) {
      gl.deleteTexture(f.texture);
      gl.deleteFramebuffer(f.fbo);
    }
    fbos.length = 0;
  };

  const resolution = (res: number) => {
    let aspect = gl.drawingBufferWidth / gl.drawingBufferHeight;
    if (aspect < 1) aspect = 1 / aspect;
    const min = Math.round(res);
    const max = Math.round(res * aspect);
    return gl.drawingBufferWidth > gl.drawingBufferHeight ? { w: max, h: min } : { w: min, h: max };
  };

  // The card field: one framebuffer, two colour targets, written in one pass.
  let field: { fbo: WebGLFramebuffer; textures: [WebGLTexture, WebGLTexture]; width: number; height: number } | null = null;
  const freeField = () => {
    if (!field) return;
    gl.deleteFramebuffer(field.fbo);
    for (const t of field.textures) gl.deleteTexture(t);
    field = null;
  };
  const initField = () => {
    freeField();
    const width = Math.max(1, Math.round(gl.drawingBufferWidth * CONFIG.fieldScale));
    const height = Math.max(1, Math.round(gl.drawingBufferHeight * CONFIG.fieldScale));
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const textures = [0, 1].map((i) => {
      const t = gl.createTexture()!;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0);
      return t;
    }) as [WebGLTexture, WebGLTexture];
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    field = { fbo, textures, width, height };
  };

  let dye: DoubleFBO, velocity: DoubleFBO, divergence: FBO, curl: FBO, pressure: DoubleFBO;
  const initFields = () => {
    freeAll();
    initField();
    const s = resolution(CONFIG.simResolution);
    const d = resolution(CONFIG.dyeResolution);
    dye = createDouble(d.w, d.h);
    velocity = createDouble(s.w, s.h);
    divergence = createFBO(s.w, s.h);
    curl = createFBO(s.w, s.h);
    pressure = createDouble(s.w, s.h);
  };

  const resizeCanvas = (density: number) => {
    const dpr = Math.min(window.devicePixelRatio || 1, density);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width === w && canvas.height === h) return false;
    canvas.width = w;
    canvas.height = h;
    return true;
  };
  resizeCanvas(CONFIG.density);
  initFields();

  const bind = (p: Program) => {
    gl.useProgram(p.program);
    return p.uniforms;
  };

  return {
    resize(density) {
      if (resizeCanvas(density)) initFields();
    },

    splat(x, y, dx, dy, color, radiusScale) {
      const aspect = canvas.width / canvas.height;
      let radius = (CONFIG.splatRadius / 100) * radiusScale;
      if (aspect > 1) radius *= aspect;
      let u = bind(P.splat);
      gl.uniform1i(u.uTarget, velocity.read.attach(0));
      gl.uniform1f(u.aspectRatio, aspect);
      gl.uniform2f(u.point, x, y);
      gl.uniform3f(u.color, dx, dy, 0);
      gl.uniform1f(u.radius, radius);
      blit(velocity.write);
      velocity.swap();
      if (color[0] + color[1] + color[2] > 0) {
        u = bind(P.splat);
        gl.uniform1i(u.uTarget, dye.read.attach(0));
        gl.uniform3f(u.color, color[0], color[1], color[2]);
        blit(dye.write);
        dye.swap();
      }
    },

    step(dt, shiftX, shiftY) {
      let u = bind(P.curl);
      gl.uniform2f(u.texelSize, velocity.texelX, velocity.texelY);
      gl.uniform1i(u.uVelocity, velocity.read.attach(0));
      blit(curl);

      u = bind(P.vorticity);
      gl.uniform2f(u.texelSize, velocity.texelX, velocity.texelY);
      gl.uniform1i(u.uVelocity, velocity.read.attach(0));
      gl.uniform1i(u.uCurl, curl.attach(1));
      gl.uniform1f(u.curl, CONFIG.curl);
      gl.uniform1f(u.dt, dt);
      blit(velocity.write);
      velocity.swap();

      u = bind(P.divergence);
      gl.uniform2f(u.texelSize, velocity.texelX, velocity.texelY);
      gl.uniform1i(u.uVelocity, velocity.read.attach(0));
      blit(divergence);

      u = bind(P.clear);
      gl.uniform1i(u.uTexture, pressure.read.attach(0));
      gl.uniform1f(u.value, CONFIG.pressure);
      blit(pressure.write);
      pressure.swap();

      u = bind(P.pressure);
      gl.uniform2f(u.texelSize, velocity.texelX, velocity.texelY);
      gl.uniform1i(u.uDivergence, divergence.attach(0));
      for (let i = 0; i < CONFIG.pressureIterations; i++) {
        gl.uniform1i(u.uPressure, pressure.read.attach(1));
        blit(pressure.write);
        pressure.swap();
      }

      u = bind(P.gradient);
      gl.uniform2f(u.texelSize, velocity.texelX, velocity.texelY);
      gl.uniform1i(u.uPressure, pressure.read.attach(0));
      gl.uniform1i(u.uVelocity, velocity.read.attach(1));
      blit(velocity.write);
      velocity.swap();

      u = bind(P.advection);
      gl.uniform2f(u.texelSize, velocity.texelX, velocity.texelY);
      gl.uniform2f(u.shift, shiftX, shiftY);
      gl.uniform1i(u.uVelocity, velocity.read.attach(0));
      gl.uniform1i(u.uSource, velocity.read.attach(0));
      gl.uniform1f(u.dt, dt);
      gl.uniform1f(u.dissipation, CONFIG.velocityDissipation);
      blit(velocity.write);
      velocity.swap();

      gl.uniform1i(u.uVelocity, velocity.read.attach(0));
      gl.uniform1i(u.uSource, dye.read.attach(1));
      gl.uniform1f(u.dissipation, CONFIG.densityDissipation);
      blit(dye.write);
      dye.swap();
    },

    draw(s) {
      if (!field) return;
      // 1. The card field, at a quarter of the resolution.
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, cardTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, MAX_CARDS, 2, gl.RGBA, gl.FLOAT, s.cards);
      let u = bind(P.field);
      gl.uniform1i(u.uCards, 2);
      gl.uniform1i(u.uCount, s.count);
      gl.uniform2f(u.uCss, s.css[0], s.css[1]);
      gl.uniform2f(u.uCam, s.cam[0], s.cam[1]);
      gl.uniform1f(u.uZoom, s.zoom);
      gl.uniform3f(u.uLight, s.light[0], s.light[1], s.light[2]);
      gl.uniform1f(u.uRadius, s.radius);
      gl.bindFramebuffer(gl.FRAMEBUFFER, field.fbo);
      gl.viewport(0, 0, field.width, field.height);
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);

      // 2. The liquid, at full resolution, reading the field.
      u = bind(P.liquid);
      gl.uniform1i(u.uVelocity, velocity.read.attach(0));
      gl.uniform1i(u.uDye, dye.read.attach(1));
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, field.textures[0]);
      gl.uniform1i(u.uField0, 3);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, field.textures[1]);
      gl.uniform1i(u.uField1, 4);
      gl.uniform2f(u.uCss, s.css[0], s.css[1]);
      gl.uniform2f(u.uCam, s.cam[0], s.cam[1]);
      gl.uniform1f(u.uZoom, s.zoom);
      gl.uniform1f(u.uTime, s.time);
      gl.uniform3f(u.uLight, s.light[0], s.light[1], s.light[2]);
      gl.uniform1f(u.uMotion, s.motion);
      gl.uniform2f(u.uVel, s.vel[0], s.vel[1]);
      gl.uniform1f(u.uBlue, s.blue);
      gl.uniform1f(u.uReveal, s.reveal);
      gl.uniform1f(u.uDensity, canvas.width / Math.max(1, canvas.clientWidth));
      blit(null);
    },

    dispose() {
      freeAll();
      freeField();
      for (const p of programs) gl.deleteProgram(p.program);
      for (const sh of shaders) gl.deleteShader(sh);
      gl.deleteTexture(cardTex);
      gl.deleteBuffer(vbo);
      gl.deleteBuffer(ibo);
      // No loseContext(): a canvas hands back the same context, so a remount (StrictMode) would get a dead one.
    },
  };
}
