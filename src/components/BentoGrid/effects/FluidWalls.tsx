'use client';

/**
 * FluidWalls — the tray's walls as ink in lacquer.
 *
 * A WebGL2 fluid sim drawn behind the card layer, so it only shows in the
 * gaps between compartments. The cursor stirs it; hovering a card bleeds the
 * card's category hue into the seams around it; panning carries the ink along
 * with the board (advection `shift`) and a fast fling sends a current through it.
 *
 * Tuned for restraint (low curl and force, no bloom, soft-clipped ink), runs
 * at a quarter-ish resolution, sleeps when nothing moves, pauses under the
 * viewfinder, and isn't mounted at all under reduced motion or without
 * WebGL2 + float render targets: the walls are then the plain CSS wall colour.
 */

import { useEffect, useRef, type MutableRefObject } from 'react';
import type { Camera } from '../BentoGrid.types';
import { canvasToScreen } from '../core';
import * as S from './fluidShaders';

const CONFIG = {
  simResolution: 128,
  dyeResolution: 560,
  densityDissipation: 1.2,
  velocityDissipation: 0.3,
  pressure: 0.8,
  pressureIterations: 16,
  curl: 8,
  /** Splat radius, in % of the short side (squared falloff in the shader). */
  splatRadius: 0.16,
  splatForce: 2600,
  /** Dye per pointer splat, scaled by pointer speed. */
  pointerInk: 0.06,
  /** Dye per perimeter splat when a card is entered. */
  rimInk: 0.05,
  /** Board speed (px/frame) above which panning pushes a current through the walls. */
  currentThreshold: 6,
  /** Stop stepping this long after the last input, once the ink has faded. */
  sleepAfterMs: 5000,
  maxDpr: 1.25,
} as const;

/** The wall's lacquer, linear-ish rgb 0..1 (#221d1a: a touch deeper than --color-wall so ink reads). */
const BASE: [number, number, number] = [0x22 / 255, 0x1d / 255, 0x1a / 255];
/** Ink when the pointer isn't over a card: the orange accent. */
const DEFAULT_HUE = '#e8823f';

interface FluidWallsProps {
  cameraRef: MutableRefObject<Camera>;
  windowSize: { width: number; height: number };
}

export function FluidWalls({ cameraRef, windowSize }: FluidWallsProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef(windowSize);
  useEffect(() => {
    sizeRef.current = windowSize;
  }, [windowSize]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const sim = createSim(canvas);
    canvas.style.display = sim ? '' : 'none';
    if (!sim) return;
    return startLoop(sim, canvas, cameraRef, sizeRef);
  }, [cameraRef]);

  return <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />;
}

// =============================================================================
// LOOP: input → splats → step → draw
// =============================================================================

interface Pointer {
  x: number;
  y: number;
  dx: number;
  dy: number;
  moved: boolean;
  inside: boolean;
  hue: [number, number, number];
}

function startLoop(
  sim: Sim,
  canvas: HTMLCanvasElement,
  cameraRef: MutableRefObject<Camera>,
  sizeRef: MutableRefObject<{ width: number; height: number }>,
) {
  const hues = new Map<string, [number, number, number]>();
  const hueFor = (category: string | null): [number, number, number] => {
    const key = category ?? '';
    let rgb = hues.get(key);
    if (!rgb) {
      const css = category
        ? getComputedStyle(document.documentElement).getPropertyValue(`--cat-${category}`).trim() || DEFAULT_HUE
        : DEFAULT_HUE;
      rgb = parseHex(css);
      hues.set(key, rgb);
    }
    return rgb;
  };

  const pointer: Pointer = { x: 0, y: 0, dx: 0, dy: 0, moved: false, inside: false, hue: hueFor(null) };
  // The lamp (sheen) trails the pointer a little.
  const lamp = { x: 0.5, y: 0.5, strength: 0 };
  let lastActivity = performance.now();
  let hoveredCell: Element | null = null;

  const onMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return;
    const { width, height } = sizeRef.current;
    const x = e.clientX / width;
    const y = 1 - e.clientY / height;
    if (pointer.inside) {
      pointer.dx += x - pointer.x;
      pointer.dy += y - pointer.y;
    }
    pointer.x = x;
    pointer.y = y;
    pointer.moved = true;
    pointer.inside = true;
    lastActivity = performance.now();

    // Entering a card: its hue becomes the ink, and bleeds into the seams around it.
    const cell = (e.target as Element | null)?.closest?.('[data-hue]') ?? null;
    if (cell !== hoveredCell) {
      hoveredCell = cell;
      if (cell) {
        pointer.hue = hueFor(cell.getAttribute('data-hue'));
        rimSplats(cell.getBoundingClientRect(), pointer.hue);
      }
    }
  };
  const onLeave = () => {
    pointer.inside = false;
  };

  const rimSplats = (r: DOMRect, hue: [number, number, number]) => {
    const { width, height } = sizeRef.current;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    // Corners and edge midpoints, nudged just outside the card, pushed outward.
    const pts: [number, number][] = [
      [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1],
    ];
    for (const [ux, uy] of pts) {
      const sx = cx + ux * (r.width / 2 + 4);
      const sy = cy + uy * (r.height / 2 + 4);
      const len = Math.hypot(ux, uy);
      sim.splat(sx / width, 1 - sy / height, (ux / len) * 180, (-uy / len) * 180, scale(hue, CONFIG.rimInk), 1.6);
    }
  };

  window.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('pointerleave', onLeave);

  // A soft first breath of orange from the middle, under the home group.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    sim.splat(0.5 + Math.cos(a) * 0.05, 0.5 + Math.sin(a) * 0.08, Math.cos(a) * 400, Math.sin(a) * 400, scale(hueFor(null), 0.03), 2.4);
  }

  let lastBoard: { x: number; y: number } | null = null;
  let lastTime = performance.now();
  let frame = 0;

  const tick = (now: number) => {
    frame = requestAnimationFrame(tick);
    const dt = Math.min((now - lastTime) / 1000, 1 / 60);
    lastTime = now;
    const { width, height } = sizeRef.current;

    // The board's motion this frame, in screen px, from where its origin lands.
    const board = canvasToScreen(0, 0, cameraRef.current, { width, height });
    const bdx = lastBoard ? board.x - lastBoard.x : 0;
    const bdy = lastBoard ? board.y - lastBoard.y : 0;
    lastBoard = board;
    const boardMoving = Math.abs(bdx) + Math.abs(bdy) > 0.05;
    if (boardMoving) lastActivity = now;

    // Paused under the viewfinder and while asleep (the canvas keeps its last frame).
    if (document.querySelector('[aria-modal="true"]')) return;
    if (now - lastActivity > CONFIG.sleepAfterMs && !pointer.moved) return;

    sim.resize();

    if (pointer.moved && (pointer.dx || pointer.dy)) {
      const speed = Math.min(1, Math.hypot(pointer.dx * width, pointer.dy * height) / 40);
      sim.splat(
        pointer.x,
        pointer.y,
        pointer.dx * CONFIG.splatForce * aspectX(width, height),
        pointer.dy * CONFIG.splatForce * aspectY(width, height),
        scale(pointer.hue, CONFIG.pointerInk * speed),
        1,
      );
    }
    pointer.dx = pointer.dy = 0;
    pointer.moved = false;

    // A fling: a wide, gentle current along the pan, no ink, so the ink already there swirls.
    const boardSpeed = Math.hypot(bdx, bdy);
    if (boardSpeed > CONFIG.currentThreshold) {
      const k = Math.min(boardSpeed, 60) * 6;
      const ux = bdx / boardSpeed;
      const uy = -bdy / boardSpeed;
      for (let i = 0; i < 2; i++) {
        sim.splat(Math.random(), Math.random(), ux * k, uy * k, [0, 0, 0], 6);
      }
    }

    // Sheen: the lamp eases toward the pointer and fades while it's away.
    lamp.x += (pointer.x - lamp.x) * 0.14;
    lamp.y += (pointer.y - lamp.y) * 0.14;
    lamp.strength += ((pointer.inside ? 1 : 0) - lamp.strength) * 0.08;

    sim.step(dt, bdx / width, -bdy / height);
    sim.draw(lamp, now / 1000);
  };
  frame = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerleave', onLeave);
    sim.dispose();
    void canvas;
  };
}

function aspectX(w: number, h: number) {
  return w < h ? w / h : 1;
}
function aspectY(w: number, h: number) {
  return w > h ? h / w : 1;
}

function scale(c: [number, number, number], k: number): [number, number, number] {
  return [c[0] * k, c[1] * k, c[2] * k];
}

function parseHex(css: string): [number, number, number] {
  const hex = css.replace('#', '');
  const full = hex.length === 3 ? hex.split('').map((c) => c + c).join('') : hex.slice(0, 6);
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return parseHex(DEFAULT_HUE);
  // Desaturate a little toward the lacquer so ink reads as light in lacquer, not paint.
  const rgb: [number, number, number] = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  const grey = (rgb[0] + rgb[1] + rgb[2]) / 3;
  return rgb.map((v) => v * 0.7 + grey * 0.3) as [number, number, number];
}

// =============================================================================
// SIM: WebGL2 stable fluids
// =============================================================================

interface Sim {
  resize(): void;
  splat(x: number, y: number, dx: number, dy: number, color: [number, number, number], radiusScale: number): void;
  step(dt: number, shiftX: number, shiftY: number): void;
  draw(lamp: { x: number; y: number; strength: number }, time: number): void;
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
  width: number;
  height: number;
  texelX: number;
  texelY: number;
}

type Program = { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> };

function createSim(canvas: HTMLCanvasElement): Sim | null {
  const gl = canvas.getContext('webgl2', { alpha: false, depth: false, stencil: false, antialias: false, preserveDrawingBuffer: false });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;
  gl.getExtension('OES_texture_float_linear');

  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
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

  let P: Record<'splat' | 'advection' | 'divergence' | 'curl' | 'vorticity' | 'pressure' | 'gradient' | 'clear' | 'display', Program>;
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
      display: program(S.DISPLAY),
    };
  } catch (error) {
    if (process.env.NODE_ENV !== 'production') console.warn('FluidWalls: shaders failed, walls stay plain.', error);
    return null;
  }

  // Full-screen quad.
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, -1, 1, 1, 1, 1, -1]), gl.STATIC_DRAW);
  const ibo = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 0, 2, 3]), gl.STATIC_DRAW);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.enableVertexAttribArray(0);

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
      width: w,
      height: h,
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

  let dye: DoubleFBO, velocity: DoubleFBO, divergence: FBO, curl: FBO, pressure: DoubleFBO;
  const initFields = () => {
    freeAll();
    const s = resolution(CONFIG.simResolution);
    const d = resolution(CONFIG.dyeResolution);
    dye = createDouble(d.w, d.h);
    velocity = createDouble(s.w, s.h);
    divergence = createFBO(s.w, s.h);
    curl = createFBO(s.w, s.h);
    pressure = createDouble(s.w, s.h);
  };

  const resizeCanvas = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.maxDpr);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width === w && canvas.height === h) return false;
    canvas.width = w;
    canvas.height = h;
    return true;
  };
  resizeCanvas();
  initFields();

  const bind = (p: Program) => {
    gl.useProgram(p.program);
    return p.uniforms;
  };

  return {
    resize() {
      // Fields are rebuilt (ink lost) only when the window actually changes size.
      if (resizeCanvas()) initFields();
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

    draw(lamp, time) {
      const u = bind(P.display);
      gl.uniform1i(u.uDye, dye.read.attach(0));
      gl.uniform3f(u.base, BASE[0], BASE[1], BASE[2]);
      gl.uniform2f(u.lamp, lamp.x, lamp.y);
      gl.uniform1f(u.lampStrength, lamp.strength);
      gl.uniform1f(u.aspectRatio, canvas.width / canvas.height);
      gl.uniform1f(u.time, time);
      blit(null);
    },

    dispose() {
      freeAll();
      for (const p of programs) gl.deleteProgram(p.program);
      gl.deleteBuffer(vbo);
      gl.deleteBuffer(ibo);
      // No loseContext(): a canvas hands back the same context, so a remount
      // (StrictMode, fast refresh) would get a dead one.
    },
  };
}
