import type { RefObject } from 'react';
import { GRID } from '../BentoGrid.constants';
import type { Camera, Rect } from '../BentoGrid.types';

/*
 * Purple ink under the tray, simulated on the GPU (WebGL2, stable fluids). The pointer stirs
 * dye into the board; it swirls (vorticity confinement) and fades. Cards are walls, so the ink
 * routes through the seams; cards the filter dims aren't walls, so it opens into their space.
 * The flow is solved at half resolution; the ink it carries is kept at full resolution and isn't
 * clipped by the walls (the cards cover it), so a 6px seam gets smooth colour rather than three
 * blocky cells. Every step reprojects both through the camera's pan and zoom, so the ink stays put
 * on the board, and a pan stirs it like the pointer sweeping across the board. When nothing has stirred it for a
 * while it goes to sleep: the sim stops and only the base colour is drawn, at a low rate.
 */

// The feel, between ink (0) and mercury (1); how far a stroke reaches (0 one card .. 1 two);
// how much the still board breathes (0 still .. 1).
const TEMPO = 0.5;
const REACH = 0.5;
const AMBIENT = 0.4;

// Ink is viscous (velocity dies quickly, dye lingers); mercury keeps its momentum and clears faster.
const VEL_RATE = 1.6 - TEMPO * 1.2;
const DYE_RATE = 0.45 + TEMPO * 0.9;
const CURL = 6 + TEMPO * 26;
// Quality levels. The flow grid's size (1/n of the screen), the ink's (fraction of full resolution,
// capped at about a 2K screen), the pressure solver's iterations, and how often the sim steps (every
// frame, or every other frame with the picture reprojected in between). The last level has no sim at
// all: only the breathing base and a soft glow that follows the pointer. A machine starts at the level
// its hardware suggests (startLevel) and steps down when frames run slow while the ink moves.
type Level = { flow: number; ink: number; iterations: number; every: number; sim: boolean };
const LEVELS: Level[] = [
  { flow: 2, ink: 1, iterations: 20, every: 1, sim: true },
  { flow: 2, ink: 0.6, iterations: 14, every: 1, sim: true },
  { flow: 3, ink: 0.5, iterations: 10, every: 2, sim: true },
  { flow: 16, ink: 0.02, iterations: 0, every: 1, sim: false },
];
const FLOOR = LEVELS.length - 1;

/** Where to start, from what the browser says about the machine. */
function startLevel(renderer: string): number {
  const nav = navigator as Navigator & { deviceMemory?: number };
  // Phones and tablets (no hover, coarse pointer), and software rendering: no sim.
  if (window.matchMedia('(hover: none), (pointer: coarse)').matches) return FLOOR;
  if (/swiftshader|llvmpipe|softpipe|basic render|software/i.test(renderer)) return FLOOR;
  const cores = nav.hardwareConcurrency || 4;
  const memory = nav.deviceMemory ?? 8;
  if (cores <= 2 || memory <= 2) return 2;
  // Few cores, little memory or an Intel GPU (integrated): skip the top level.
  if (cores <= 4 || memory <= 4 || /intel/i.test(renderer)) return 1;
  return 0;
}
const MAX_DYE_TEXELS = 2_400_000;
// Step down when the median frame takes longer than this (ms) over STEP_FRAMES moving frames. The
// median, over about two seconds, so a burst of jank (a filter fading thirty cards, a big re-render)
// isn't taken for a slow machine.
const SLOW_FRAME_MS = 24;
const STEP_FRAMES = 120;
// The breathing base has features hundreds of pixels wide, so it's drawn at 1/8 resolution and stretched.
const BASE_DIVISOR = 8;
// After this long without a stroke the dye has faded to nothing, so the sim can sleep.
const SLEEP_AFTER_MS = 9000;
// Asleep, the base colour only breathes, so a few frames a second is plenty.
const SLEEP_FRAME_MS = 100;

const VERT = `#version 300 es
in vec2 aPos;
uniform vec2 uTexel;
out vec2 vUv; out vec2 vL; out vec2 vR; out vec2 vT; out vec2 vB;
void main() {
  vUv = aPos * 0.5 + 0.5;
  vL = vUv - vec2(uTexel.x, 0.0);
  vR = vUv + vec2(uTexel.x, 0.0);
  vT = vUv + vec2(0.0, uTexel.y);
  vB = vUv - vec2(0.0, uTexel.y);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 vUv; in vec2 vL; in vec2 vR; in vec2 vT; in vec2 vB;
out vec4 o;
uniform sampler2D uSolid;
float solid(vec2 uv) { return step(0.5, texture(uSolid, uv).r); }
`;

// The walls around each cell, read once from uWalls: x left, y right, z top, w bottom (1 = wall).
const WALLS = `
uniform sampler2D uWalls;
vec4 walls() { return texture(uWalls, vUv); }
`;

const BASE = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0.0; float a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return v; }
uniform vec2 uCss; uniform vec2 uCam; uniform float uZoom; uniform float uTime;
const vec3 deep = vec3(0.10, 0.065, 0.16);
const vec3 plum = vec3(0.24, 0.14, 0.40);
vec2 worldAt(vec2 uv) { vec2 screen = vec2(uv.x, 1.0 - uv.y) * uCss; return (screen - uCss * 0.5) / max(uZoom, 0.001) - uCam; }
// Still, or barely breathing: a slow, faint swell locked to the board.
vec3 baseAt(vec2 w) {
  float breath = (fbm(w * 0.0015 + vec2(uTime * 0.012, -uTime * 0.008)) - 0.5) * ${AMBIENT.toFixed(2)};
  return mix(deep, plum, clamp(0.25 + breath * 1.4, 0.0, 1.0));
}
`;

const BASE_FS = `${HEAD}${BASE}
void main() { o = vec4(baseAt(worldAt(vUv)), 1.0); }`;

const NEIGHBOURS = `${HEAD}
void main() { o = vec4(solid(vL), solid(vR), solid(vT), solid(vB)); }`;

const ADVECT = `${HEAD}
uniform sampler2D uVelocity; uniform sampler2D uSource;
uniform vec2 uVelTexel; uniform float uDt; uniform float uDecay; uniform float uScale; uniform vec2 uShift; uniform float uMasked;
void main() {
  // Where this cell's board point was last frame (the camera may have moved), then back along the flow.
  vec2 p = 0.5 + (vUv - 0.5) * uScale + uShift;
  vec2 v = texture(uVelocity, p).xy;
  // The ink rides a slightly smoothed flow, so the flow's cell-to-cell checker (a seam is only a
  // few cells wide) doesn't print into it.
  if (uMasked < 0.5) {
    vec2 h = uVelTexel * 0.5;
    v = (texture(uVelocity, p + h).xy + texture(uVelocity, p - h).xy
       + texture(uVelocity, p + vec2(h.x, -h.y)).xy + texture(uVelocity, p + vec2(-h.x, h.y)).xy) * 0.25;
  }
  vec2 c = p - uDt * v * uVelTexel;
  float inside = step(0.0, c.x) * step(c.x, 1.0) * step(0.0, c.y) * step(c.y, 1.0);
  o = texture(uSource, c) * uDecay * inside * (1.0 - solid(vUv) * uMasked);
}`;

const DIVERGENCE = `${HEAD}${WALLS}
uniform sampler2D uVelocity;
void main() {
  // A card is a wall: no flow through it.
  vec4 n = 1.0 - walls();
  float L = texture(uVelocity, vL).x * n.x; float R = texture(uVelocity, vR).x * n.y;
  float T = texture(uVelocity, vT).y * n.z; float B = texture(uVelocity, vB).y * n.w;
  o = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`;

const CURL_FS = `${HEAD}
uniform sampler2D uVelocity;
void main() {
  float L = texture(uVelocity, vL).y; float R = texture(uVelocity, vR).y;
  float T = texture(uVelocity, vT).x; float B = texture(uVelocity, vB).x;
  o = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}`;

const VORTICITY = `${HEAD}${WALLS}
uniform sampler2D uVelocity; uniform sampler2D uCurl; uniform float uCurlAmt; uniform float uDt;
void main() {
  float L = texture(uCurl, vL).x; float R = texture(uCurl, vR).x;
  float T = texture(uCurl, vT).x; float B = texture(uCurl, vB).x;
  float C = texture(uCurl, vUv).x;
  vec2 f = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  f /= length(f) + 0.0001;
  vec4 w = walls();
  f *= uCurlAmt * C * (1.0 - max(max(w.x, w.y), max(w.z, w.w)));
  f.y *= -1.0;
  vec2 v = texture(uVelocity, vUv).xy + f * uDt;
  o = vec4(clamp(v, -1000.0, 1000.0), 0.0, 1.0);
}`;

// Pressure next to a wall mirrors this cell's (no flow into the wall).
const PRESSURE = `${HEAD}${WALLS}
uniform sampler2D uPressure; uniform sampler2D uDivergence;
void main() {
  float C = texture(uPressure, vUv).x;
  vec4 w = walls();
  float L = mix(texture(uPressure, vL).x, C, w.x); float R = mix(texture(uPressure, vR).x, C, w.y);
  float T = mix(texture(uPressure, vT).x, C, w.z); float B = mix(texture(uPressure, vB).x, C, w.w);
  o = vec4((L + R + B + T - texture(uDivergence, vUv).x) * 0.25, 0.0, 0.0, 1.0);
}`;

const GRADIENT = `${HEAD}${WALLS}
uniform sampler2D uPressure; uniform sampler2D uVelocity;
void main() {
  float C = texture(uPressure, vUv).x;
  vec4 w = walls();
  float L = mix(texture(uPressure, vL).x, C, w.x); float R = mix(texture(uPressure, vR).x, C, w.y);
  float T = mix(texture(uPressure, vT).x, C, w.z); float B = mix(texture(uPressure, vB).x, C, w.w);
  vec2 v = (texture(uVelocity, vUv).xy - vec2(R - L, T - B)) * (1.0 - solid(vUv));
  o = vec4(v, 0.0, 1.0);
}`;

const SCALE = `${HEAD}
uniform sampler2D uSource; uniform float uValue;
void main() { o = texture(uSource, vUv) * uValue; }`;

const SPLAT = `${HEAD}
uniform vec2 uPoint; uniform vec4 uValue; uniform float uRadius; uniform float uAspect; uniform float uRadial; uniform float uMasked;
void main() {
  vec2 p = vUv - uPoint;
  p.x *= uAspect;
  // uRadial pushes outward from the point: the pointer pressing on a card squeezes the seams around it.
  vec4 add = uValue + vec4(normalize(p + 1e-6) * uRadial, 0.0, 0.0);
  // Blended onto the target (ONE, ONE) and drawn only inside the splat's box.
  o = exp(-dot(p, p) / uRadius) * add * (1.0 - solid(vUv) * uMasked);
}`;

const SHOW = `${HEAD}
uniform sampler2D uDye; uniform sampler2D uBase; uniform vec2 uCss;
// uView: on a frame the sim skips, where the ink last drawn now sits (scale, shift), so it stays on
// the board while the camera moves. uGlow: the no-sim level's pointer glow (uv, strength, radius).
uniform vec3 uView; uniform vec4 uGlow;
const vec3 violet = vec3(0.62, 0.45, 0.98);
const vec3 lilac = vec3(0.88, 0.80, 1.0);
uniform vec2 uTexel;
void main() {
  // A light blur (about two pixels) melts the half-resolution flow's blocks inside narrow seams.
  vec2 uv = 0.5 + (vUv - 0.5) * uView.x + uView.yz;
  vec2 q = uTexel * 1.3;
  vec4 s = (texture(uDye, uv) * 2.0 + texture(uDye, uv + q) + texture(uDye, uv - q)
          + texture(uDye, uv + vec2(q.x, -q.y)) + texture(uDye, uv + vec2(-q.x, q.y))) / 6.0;
  float d = max(s.r, 0.0);
  // Each stroke carries a tint in g (scaled by its amount): leaning magenta or blue, so trails
  // that swirl together marble instead of reading as one flat violet.
  float tint = clamp(s.g / max(d, 0.02), -1.0, 1.0);
  // A wide, soft average for a glow around the ink (no fine slopes, so no speckle).
  vec2 e = 14.0 / uCss;
  float halo = (texture(uDye, uv + vec2(e.x, 0.0)).r + texture(uDye, uv - vec2(e.x, 0.0)).r
              + texture(uDye, uv + vec2(0.0, e.y)).r + texture(uDye, uv - vec2(0.0, e.y)).r
              + texture(uDye, uv + e).r + texture(uDye, uv - e).r
              + texture(uDye, uv + vec2(e.x, -e.y)).r + texture(uDye, uv + vec2(-e.x, e.y)).r) / 8.0;
  // One brightness rule everywhere: nothing depends on where the walls are, so corners and
  // crossings can't come out as squares.
  float a = 1.0 - exp(-d * 2.2);
  vec3 magenta = vec3(0.72, 0.32, 0.90);
  vec3 blue = vec3(0.40, 0.44, 1.0);
  vec3 indigo = vec3(0.17, 0.10, 0.38);
  vec3 body = mix(violet, tint > 0.0 ? magenta : blue, smoothstep(0.1, 0.8, abs(tint)) * 0.85);
  vec3 col = texture(uBase, vUv).rgb;
  col += body * (1.0 - exp(-max(halo, 0.0) * 1.4)) * 0.07;
  // Thin wisps are deep indigo, the body is the stroke's colour, the densest cores glow lilac.
  col = mix(col, mix(indigo, body * 0.8, smoothstep(0.1, 0.45, a)), smoothstep(0.02, 0.18, a));
  col = mix(col, body, smoothstep(0.35, 0.75, a) * 0.9);
  col = mix(col, lilac, smoothstep(0.88, 1.0, a) * 0.3);
  vec2 g = vUv - uGlow.xy;
  g.x *= uCss.x / uCss.y;
  col += violet * uGlow.z * exp(-dot(g, g) / (uGlow.w * uGlow.w)) * 0.3;
  o = vec4(col, 1.0);
}`;

type Program = { prog: WebGLProgram; u: (name: string) => WebGLUniformLocation | null };
type Target = { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number };
type Double = { read: Target; write: Target; swap: () => void };

/** Starts the ink on `canvas`; returns its cleanup, or null where WebGL2 float targets aren't available. */
export function runInk(canvas: HTMLCanvasElement, cameraRef: RefObject<Camera>, solidsRef?: RefObject<Rect[] | null>): (() => void) | null {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;

  const shaders: WebGLShader[] = [];
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.warn('[ink]', gl.getShaderInfoLog(s));
    shaders.push(s);
    return s;
  };
  const vs = compile(gl.VERTEX_SHADER, VERT);
  const programs: WebGLProgram[] = [];
  const program = (frag: string): Program => {
    const prog = gl.createProgram()!;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, frag));
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.linkProgram(prog);
    programs.push(prog);
    const cache = new Map<string, WebGLUniformLocation | null>();
    return {
      prog,
      u: (name) => {
        if (!cache.has(name)) cache.set(name, gl.getUniformLocation(prog, name));
        return cache.get(name)!;
      },
    };
  };

  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const P = {
    neighbours: program(NEIGHBOURS),
    advect: program(ADVECT),
    divergence: program(DIVERGENCE),
    curl: program(CURL_FS),
    vorticity: program(VORTICITY),
    pressure: program(PRESSURE),
    gradient: program(GRADIENT),
    scale: program(SCALE),
    splat: program(SPLAT),
    show: program(SHOW),
    base: program(BASE_FS),
  };
  const dispose = () => {
    for (const p of programs) gl.deleteProgram(p);
    for (const s of shaders) gl.deleteShader(s);
    gl.deleteBuffer(buffer);
  };
  if (programs.some((p) => !gl.getProgramParameter(p, gl.LINK_STATUS))) {
    dispose();
    return null;
  }

  const targets: Target[] = [];
  const target = (w: number, h: number): Target => {
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const t = { tex, fbo, w, h };
    targets.push(t);
    return t;
  };
  const double = (w: number, h: number): Double => {
    const d = {
      read: target(w, h),
      write: target(w, h),
      swap: () => {
        const r = d.read;
        d.read = d.write;
        d.write = r;
      },
    };
    return d;
  };
  const freeTargets = () => {
    for (const t of targets) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    targets.length = 0;
  };
  const clear = (...ts: Target[]) => {
    gl.clearColor(0, 0, 0, 0);
    for (const t of ts) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  };

  // Sim state, rebuilt when the canvas changes size. Half resolution, so a seam between cards is
  // a channel a few cells wide.
  let W = 0;
  let H = 0;
  let sw = 0;
  let sh = 0;
  // Chrome masks RENDERER ("WebKit WebGL"); its debug extension has the real GPU name. Firefox's
  // RENDERER is already useful (and it warns about the extension), so that's only asked when needed.
  let renderer = String(gl.getParameter(gl.RENDERER) ?? '');
  if (/^webkit/i.test(renderer)) {
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    if (info) renderer = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) ?? renderer);
  }
  let level = startLevel(renderer);
  // On battery (where the browser says so), start a level lower.
  const battery = (navigator as Navigator & { getBattery?: () => Promise<{ charging: boolean }> }).getBattery;
  battery
    ?.call(navigator)
    .then((b) => {
      if (!b.charging && level < 2 && !stopped) {
        level++;
        if (W) build(W, H, true);
      }
    })
    .catch(() => {});
  let solidMap: Target, wallMap: Target, divergence: Target, curl: Target, baseMap: Target;
  let vel: Double, dye: Double, pressure: Double;
  // keep: carry the ink and its flow over into the new targets (a quality step), rather than starting afresh.
  const build = (w: number, h: number, keep = false) => {
    const old = keep ? { vel: vel.read, dye: dye.read, pressure: pressure.read, all: targets.splice(0) } : null;
    freeTargets();
    W = w;
    H = h;
    const q = LEVELS[level];
    sw = Math.max(32, Math.round(w / q.flow));
    sh = Math.max(32, Math.round(h / q.flow));
    baseMap = target(Math.max(8, Math.ceil(w / BASE_DIVISOR)), Math.max(8, Math.ceil(h / BASE_DIVISOR)));
    solidMap = target(sw, sh);
    wallMap = target(sw, sh);
    divergence = target(sw, sh);
    curl = target(sw, sh);
    vel = double(sw, sh);
    const k = Math.min(q.ink, Math.sqrt(MAX_DYE_TEXELS / (w * h)));
    dye = double(Math.max(32, Math.round(w * k)), Math.max(32, Math.round(h * k)));
    pressure = double(sw, sh);
    wallsKey = '';
    if (old) {
      copy(old.vel, vel.read);
      copy(old.dye, dye.read);
      copy(old.pressure, pressure.read);
      for (const t of old.all) {
        gl.deleteTexture(t.tex);
        gl.deleteFramebuffer(t.fbo);
      }
    }
  };
  // Resamples one field into another of any size (uv in, uv out).
  const copy = (from: Target, to: Target) => {
    bind(P.scale);
    tex(P.scale, 'uSource', from);
    gl.uniform1f(P.scale.u('uValue'), 1);
    draw(to);
  };

  let unit = 0;
  const tex = (p: Program, name: string, t: Target) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.uniform1i(p.u(name), unit);
    unit++;
  };
  const bind = (p: Program) => {
    gl.useProgram(p.prog);
    gl.uniform2f(p.u('uTexel'), 1 / sw, 1 / sh);
    unit = 0;
    // Only the maps a pass reads are bound, so no pass samples the target it draws into.
    if (p.u('uSolid')) tex(p, 'uSolid', solidMap);
    if (p.u('uWalls')) tex(p, 'uWalls', wallMap);
  };
  const draw = (to: Target | null) => {
    if (to) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
      gl.viewport(0, 0, to.w, to.h);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  // The cards that are walls, drawn into solidMap with scissored clears, then each cell's four
  // neighbours packed into wallMap so the solver reads one texel instead of four. Redrawn only when
  // the camera or the cards change. Each card is pulled in so the seam between two stays at least
  // ~2.5 cells open at any zoom.
  let wallsKey = '';
  let wallsRects: Rect[] | null = null;
  const drawWalls = (cam: Camera) => {
    const rects = solidsRef?.current ?? null;
    const key = `${cam.x},${cam.y},${cam.zoom}`;
    if (key === wallsKey && rects === wallsRects) return;
    wallsKey = key;
    wallsRects = rects;
    gl.bindFramebuffer(gl.FRAMEBUFFER, solidMap.fbo);
    gl.viewport(0, 0, sw, sh);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (rects?.length) {
      const k = sw / W;
      const z = cam.zoom;
      const inset = Math.max(0.5, (2.5 - GRID.GAP * z * k) / 2);
      gl.enable(gl.SCISSOR_TEST);
      gl.clearColor(1, 0, 0, 1);
      for (const r of rects) {
        const x0 = ((r.x + cam.x) * z + W / 2) * k + inset;
        const y0 = ((r.y + cam.y) * z + H / 2) * k + inset;
        const x1 = x0 + r.width * z * k - inset * 2;
        const y1 = y0 + r.height * z * k - inset * 2;
        if (x1 < 0 || y1 < 0 || x0 > sw || y0 > sh || x1 <= x0 || y1 <= y0) continue;
        const sx = Math.round(x0);
        const sy = Math.round(sh - y1);
        gl.scissor(sx, sy, Math.max(1, Math.round(x1) - sx), Math.max(1, Math.round(sh - y0) - sy));
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      gl.disable(gl.SCISSOR_TEST);
    }
    bind(P.neighbours);
    draw(wallMap);
  };

  const splat = (into: Double, x: number, y: number, value: [number, number, number, number], radiusPx: number, radial = 0) => {
    const p = P.splat;
    bind(p);
    gl.uniform2f(p.u('uPoint'), x / W, 1 - y / H);
    gl.uniform4f(p.u('uValue'), ...value);
    gl.uniform1f(p.u('uRadius'), (radiusPx / H) ** 2);
    gl.uniform1f(p.u('uAspect'), W / H);
    gl.uniform1f(p.u('uRadial'), radial);
    gl.uniform1f(p.u('uMasked'), into === dye ? 0 : 1);
    // Past three radii the gaussian is nothing, so only that box is drawn, added onto the field in place.
    const t = into.read;
    const kx = t.w / W;
    const ky = t.h / H;
    const r3 = radiusPx * 3;
    const x0 = Math.max(0, Math.floor((x - r3) * kx));
    const y0 = Math.max(0, Math.floor((H - y - r3) * ky));
    const x1 = Math.min(t.w, Math.ceil((x + r3) * kx));
    const y1 = Math.min(t.h, Math.ceil((H - y + r3) * ky));
    if (x1 <= x0 || y1 <= y0) return;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x0, y0, x1 - x0, y1 - y0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    draw(t);
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
  };

  const advect = (field: Double, dt: number, rate: number, scale: number, shift: [number, number]) => {
    const p = P.advect;
    bind(p);
    tex(p, 'uVelocity', vel.read);
    tex(p, 'uSource', field.read);
    gl.uniform2f(p.u('uVelTexel'), 1 / sw, 1 / sh);
    gl.uniform1f(p.u('uDt'), dt);
    gl.uniform1f(p.u('uDecay'), 1 / (1 + rate * dt));
    gl.uniform1f(p.u('uScale'), scale);
    gl.uniform2f(p.u('uShift'), shift[0], shift[1]);
    // The flow stops at the walls; the ink isn't clipped (the cards cover it), so its edges stay smooth.
    gl.uniform1f(p.u('uMasked'), field === dye ? 0 : 1);
    draw(field.write);
    field.swap();
  };

  const pointer = { x: 0, y: 0, lx: 0, ly: 0, inside: false, seen: false, clicks: [] as { x: number; y: number }[] };

  // stroke: how far the pointer moved over the board this frame, in screen px.
  const step = (dt: number, scale: number, shift: [number, number], zoom: number, stroke: [number, number]) => {
    // curl → vorticity → divergence → pressure → subtract → advect
    bind(P.curl);
    tex(P.curl, 'uVelocity', vel.read);
    draw(curl);
    bind(P.vorticity);
    tex(P.vorticity, 'uVelocity', vel.read);
    tex(P.vorticity, 'uCurl', curl);
    gl.uniform1f(P.vorticity.u('uCurlAmt'), CURL);
    gl.uniform1f(P.vorticity.u('uDt'), dt);
    draw(vel.write);
    vel.swap();
    bind(P.divergence);
    tex(P.divergence, 'uVelocity', vel.read);
    draw(divergence);
    bind(P.scale);
    tex(P.scale, 'uSource', pressure.read);
    gl.uniform1f(P.scale.u('uValue'), 0.8);
    draw(pressure.write);
    pressure.swap();
    // One program and divergence texture for every iteration; only the pressure texture flips.
    bind(P.pressure);
    tex(P.pressure, 'uDivergence', divergence);
    const pressureUnit = unit;
    gl.uniform1i(P.pressure.u('uPressure'), pressureUnit);
    gl.activeTexture(gl.TEXTURE0 + pressureUnit);
    for (let i = 0; i < LEVELS[level].iterations; i++) {
      gl.bindTexture(gl.TEXTURE_2D, pressure.read.tex);
      draw(pressure.write);
      pressure.swap();
    }
    bind(P.gradient);
    tex(P.gradient, 'uPressure', pressure.read);
    tex(P.gradient, 'uVelocity', vel.read);
    draw(vel.write);
    vel.swap();
    advect(vel, dt, VEL_RATE, scale, shift);
    advect(dye, dt, DYE_RATE, scale, shift);

    // Wide enough to reach the seams around the card under the pointer: the stroke pushes that
    // ink along and outward.
    const radius = (70 + REACH * 110) * Math.min(1.4, Math.max(0.6, zoom));
    const [dx, dy] = stroke;
    const moved = Math.hypot(dx, dy);
    if (pointer.inside && moved > 0.5) {
      const k = sw / W / Math.max(dt, 1 / 120);
      splat(vel, pointer.x, pointer.y, [dx * k * 0.6, -dy * k * 0.6, 0, 0], radius, Math.min(160, moved * 6));
      // The tint drifts slowly between magenta and blue, so each stroke has its own colour.
      const amount = Math.min(0.35, 0.04 + moved * 0.004);
      const tint = Math.sin(performance.now() * 0.0006) * 0.9;
      splat(dye, pointer.x, pointer.y, [amount, amount * tint, 0, 0], radius * 0.8);
    }
    // A click bursts outward and drops a splash of a random tint.
    for (const c of pointer.clicks) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        splat(vel, c.x, c.y, [Math.cos(a) * 260, Math.sin(a) * 260, 0, 0], radius * 0.6);
      }
      splat(vel, c.x, c.y, [0, 0, 0, 0], radius * 1.4, 500);
      splat(dye, c.x, c.y, [1.6, 1.6 * (Math.random() * 2 - 1), 0, 0], radius * 1.2);
    }
  };

  const show = (cam: Camera, now: number, view: [number, number, number], glow: [number, number, number, number]) => {
    const b = P.base;
    bind(b);
    gl.uniform2f(b.u('uCss'), W, H);
    gl.uniform2f(b.u('uCam'), cam.x, cam.y);
    gl.uniform1f(b.u('uZoom'), cam.zoom);
    gl.uniform1f(b.u('uTime'), now / 1000);
    draw(baseMap);
    const p = P.show;
    bind(p);
    tex(p, 'uBase', baseMap);
    gl.uniform2f(p.u('uTexel'), 1 / dye.read.w, 1 / dye.read.h);
    tex(p, 'uDye', dye.read);
    gl.uniform2f(p.u('uCss'), W, H);
    gl.uniform3f(p.u('uView'), ...view);
    gl.uniform4f(p.u('uGlow'), ...glow);
    draw(null);
  };

  let raf = 0;
  let hold = 0;
  let last = 0;
  let stopped = false;
  let stirredAt = -Infinity;
  let awake = false;
  let shownAt = 0;
  let shownCam = '';
  let lastCam: Camera | null = null;
  let frameNo = 0;
  let steppedAt = 0;
  let glowAt = -Infinity;
  const glow = { x: 0, y: 0, amt: 0 };
  // Frame times while the ink moves, for stepping the quality down.
  const pace: number[] = [];
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  const frame = (now: number) => {
    if (stopped) return;
    // Hidden, or under the viewfinder (whose blurred backdrop would re-blur every frame the field moves).
    if (document.hidden || document.querySelector('[aria-modal="true"]')) {
      hold = window.setTimeout(() => {
        raf = requestAnimationFrame(frame);
      }, 300);
      last = 0;
      return;
    }
    raf = requestAnimationFrame(frame);
    const cam = cameraRef.current;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!cam || w < 1 || h < 1) return;
    let resized = false;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    if (w !== W || h !== H) {
      build(w, h);
      resized = true;
    }
    if (resized && !glow.amt) {
      glow.x = w / 2;
      glow.y = h / 2;
    }
    const frameMs = last ? now - last : 0;
    last = now;
    const q = LEVELS[level];
    // Since the sim's last step: where each cell's board point was then, in uv (the sim follows the
    // camera), and the stroke, the pointer's move over the board, so a scroll or pinch under a still
    // pointer sweeps it across the ink too. A drag carries the board with the pointer, so there the
    // move on screen counts instead (whichever is longer).
    let scale = 1;
    let shift: [number, number] = [0, 0];
    let stroke: [number, number] = [pointer.x - pointer.lx, pointer.y - pointer.ly];
    if (lastCam) {
      const z0 = lastCam.zoom;
      const z1 = cam.zoom;
      scale = z0 / z1;
      shift = [((lastCam.x - cam.x) * z0) / W, (-(lastCam.y - cam.y) * z0) / H];
      const bx = ((pointer.x - W / 2) / z1 - cam.x - ((pointer.lx - W / 2) / z0 - lastCam.x)) * z1;
      const by = ((pointer.y - H / 2) / z1 - cam.y - ((pointer.ly - H / 2) / z0 - lastCam.y)) * z1;
      if (Math.hypot(bx, by) > Math.hypot(stroke[0], stroke[1])) stroke = [bx, by];
    }
    if (!pointer.inside || !pointer.seen) stroke = [0, 0];

    const moving = !reduced.matches && (pointer.clicks.length > 0 || Math.hypot(stroke[0], stroke[1]) > 0.5);
    if (moving) stirredAt = now;
    const wasAwake = awake;
    awake = q.sim && !reduced.matches && now - stirredAt < SLEEP_AFTER_MS;
    if (wasAwake && !awake) clear(vel.read, vel.write, dye.read, dye.write, pressure.read, pressure.write);

    // A machine that can't keep up gets a cheaper level (the ink carries over).
    if (awake && wasAwake && frameMs > 0) pace.push(frameMs);
    if (pace.length >= STEP_FRAMES) {
      pace.sort((x, y) => x - y);
      if (pace[pace.length >> 1] > SLOW_FRAME_MS && level < FLOOR) {
        level++;
        build(w, h, true);
      }
      pace.length = 0;
    }

    // At the cheaper levels the sim steps every other frame; between steps the last picture is
    // reprojected through the camera instead.
    frameNo++;
    const stepNow = awake && frameNo % q.every === 0;
    if (stepNow) {
      const dt = Math.min((now - (steppedAt || now - 16)) / 1000, 1 / 20);
      drawWalls(cam);
      step(dt, scale, shift, cam.zoom, stroke);
      steppedAt = now;
    }
    if (stepNow || !awake) {
      lastCam = { x: cam.x, y: cam.y, zoom: cam.zoom };
      pointer.lx = pointer.x;
      pointer.ly = pointer.y;
      pointer.clicks.length = 0;
    }

    // The no-sim level's glow eases toward the pointer while it moves, and fades when it stops.
    if (!q.sim) {
      if (moving) glowAt = now;
      const target = pointer.inside && now - glowAt < 1200 ? 1 : 0;
      glow.amt += (target - glow.amt) * Math.min(1, (frameMs || 16) / 180);
      glow.x += (pointer.x - glow.x) * Math.min(1, (frameMs || 16) / 90);
      glow.y += (pointer.y - glow.y) * Math.min(1, (frameMs || 16) / 90);
      if (glow.amt < 0.003) glow.amt = 0;
    }
    const glowing = !q.sim && glow.amt > 0;

    // Asleep, draw only when the camera moves, and otherwise a few times a second for the breathing.
    const camKey = `${cam.x},${cam.y},${cam.zoom}`;
    const breathe = !reduced.matches && now - shownAt >= SLEEP_FRAME_MS;
    if (awake || glowing || resized || camKey !== shownCam || breathe) {
      const view: [number, number, number] = stepNow || !awake ? [1, 0, 0] : [scale, shift[0], shift[1]];
      const radius = (150 * Math.min(1.4, Math.max(0.6, cam.zoom))) / H;
      show(cam, reduced.matches ? 8000 : now, view, [glow.x / W, 1 - glow.y / H, glow.amt, radius]);
      shownAt = now;
      shownCam = camKey;
    }
  };

  const onMove = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    pointer.x = e.clientX - r.left;
    pointer.y = e.clientY - r.top;
    pointer.inside = pointer.x >= 0 && pointer.y >= 0 && pointer.x <= r.width && pointer.y <= r.height;
    if (!pointer.seen) {
      pointer.lx = pointer.x;
      pointer.ly = pointer.y;
      pointer.seen = true;
    }
  };
  const onDown = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    pointer.clicks.push({ x: e.clientX - r.left, y: e.clientY - r.top });
  };
  const onLeave = () => {
    pointer.inside = false;
  };
  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerdown', onDown, { passive: true });
  document.addEventListener('pointerleave', onLeave);
  raf = requestAnimationFrame(frame);

  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    window.clearTimeout(hold);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerdown', onDown);
    document.removeEventListener('pointerleave', onLeave);
    freeTargets();
    dispose();
  };
}
