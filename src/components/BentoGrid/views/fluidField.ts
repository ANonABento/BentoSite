import type { RefObject } from 'react';
import { GRID } from '../BentoGrid.constants';
import type { Camera, Rect } from '../BentoGrid.types';
import type { FieldParams } from './fieldStyles';

/*
 * Experiment: real liquid under the tray, simulated on the GPU (WebGL2).
 *  - ink: stable fluids. The pointer stirs purple dye into the board; it swirls,
 *    curls (vorticity confinement) and fades.
 *  - surface: a height-field water surface. The pointer drags a wake; waves
 *    spread, bounce and interfere, and the light catches their slopes.
 * The sim lives in screen space, but every step reprojects it through the
 * camera's pan and zoom, so the liquid stays put on the board as it moves.
 */

export type SimKind = 'ink' | 'surface';

const DEBUG_VIEWS = ['mask', 'dye', 'final'];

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

const NOISE = `
float hash(vec2 p) { p = fract(p * vec2(123.34, 345.45)); p += dot(p, p + 34.345); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0.0; float a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return v; }
uniform vec2 uCss; uniform vec2 uCam; uniform float uZoom; uniform float uTime; uniform float uAmbient;
const vec3 deep = vec3(0.10, 0.065, 0.16);
const vec3 plum = vec3(0.24, 0.14, 0.40);
const vec3 violet = vec3(0.62, 0.45, 0.98);
const vec3 lilac = vec3(0.88, 0.80, 1.0);
vec2 worldAt(vec2 uv) { vec2 screen = vec2(uv.x, 1.0 - uv.y) * uCss; return (screen - uCss * 0.5) / max(uZoom, 0.001) - uCam; }
vec3 baseAt(vec2 w) {
  float breath = (fbm(w * 0.0015 + vec2(uTime * 0.012, -uTime * 0.008)) - 0.5) * uAmbient;
  return mix(deep, plum, clamp(0.25 + breath * 1.4, 0.0, 1.0));
}
`;

const ADVECT = `${HEAD}
uniform sampler2D uVelocity; uniform sampler2D uSource;
uniform vec2 uVelTexel; uniform float uDt; uniform float uDecay; uniform float uScale; uniform vec2 uShift;
void main() {
  vec2 p = 0.5 + (vUv - 0.5) * uScale + uShift;
  vec2 c = p - uDt * texture(uVelocity, p).xy * uVelTexel;
  float inside = step(0.0, c.x) * step(c.x, 1.0) * step(0.0, c.y) * step(c.y, 1.0);
  o = texture(uSource, c) * uDecay * inside * (1.0 - solid(vUv));
}`;

const DIVERGENCE = `${HEAD}
uniform sampler2D uVelocity;
void main() {
  // A card is a wall: no flow through it.
  float L = texture(uVelocity, vL).x * (1.0 - solid(vL)); float R = texture(uVelocity, vR).x * (1.0 - solid(vR));
  float T = texture(uVelocity, vT).y * (1.0 - solid(vT)); float B = texture(uVelocity, vB).y * (1.0 - solid(vB));
  o = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`;

const CURL = `${HEAD}
uniform sampler2D uVelocity;
void main() {
  float L = texture(uVelocity, vL).y; float R = texture(uVelocity, vR).y;
  float T = texture(uVelocity, vT).x; float B = texture(uVelocity, vB).x;
  o = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}`;

const VORTICITY = `${HEAD}
uniform sampler2D uVelocity; uniform sampler2D uCurl; uniform float uCurlAmt; uniform float uDt;
void main() {
  float L = texture(uCurl, vL).x; float R = texture(uCurl, vR).x;
  float T = texture(uCurl, vT).x; float B = texture(uCurl, vB).x;
  float C = texture(uCurl, vUv).x;
  vec2 f = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  f /= length(f) + 0.0001;
  float wall = max(max(solid(vL), solid(vR)), max(solid(vT), solid(vB)));
  f *= uCurlAmt * C * (1.0 - wall);
  f.y *= -1.0;
  vec2 v = texture(uVelocity, vUv).xy + f * uDt;
  o = vec4(clamp(v, -1000.0, 1000.0), 0.0, 1.0);
}`;

const PRESSURE = `${HEAD}
uniform sampler2D uPressure; uniform sampler2D uDivergence;
void main() {
  float C = texture(uPressure, vUv).x;
  float L = mix(texture(uPressure, vL).x, C, solid(vL)); float R = mix(texture(uPressure, vR).x, C, solid(vR));
  float T = mix(texture(uPressure, vT).x, C, solid(vT)); float B = mix(texture(uPressure, vB).x, C, solid(vB));
  float d = texture(uDivergence, vUv).x;
  o = vec4((L + R + B + T - d) * 0.25, 0.0, 0.0, 1.0);
}`;

const GRADIENT = `${HEAD}
uniform sampler2D uPressure; uniform sampler2D uVelocity;
void main() {
  float C = texture(uPressure, vUv).x;
  float L = mix(texture(uPressure, vL).x, C, solid(vL)); float R = mix(texture(uPressure, vR).x, C, solid(vR));
  float T = mix(texture(uPressure, vT).x, C, solid(vT)); float B = mix(texture(uPressure, vB).x, C, solid(vB));
  vec2 v = (texture(uVelocity, vUv).xy - vec2(R - L, T - B)) * (1.0 - solid(vUv));
  o = vec4(v, 0.0, 1.0);
}`;

const SCALE = `${HEAD}
uniform sampler2D uSource; uniform float uValue;
void main() { o = texture(uSource, vUv) * uValue; }`;

const SPLAT = `${HEAD}
uniform sampler2D uTarget; uniform vec2 uPoint; uniform vec4 uValue; uniform float uRadius; uniform float uAspect; uniform float uRadial;
void main() {
  vec2 p = vUv - uPoint;
  p.x *= uAspect;
  // uRadial pushes outward from the point: the pointer pressing on a card squeezes the seams around it.
  vec4 add = uValue + vec4(normalize(p + 1e-6) * uRadial, 0.0, 0.0);
  o = texture(uTarget, vUv) + exp(-dot(p, p) / uRadius) * add * (1.0 - solid(vUv));
}`;

const WAVE = `${HEAD}
uniform sampler2D uState; uniform vec2 uTexelS; uniform float uDamp; uniform float uScale; uniform vec2 uShift;
void main() {
  vec2 p = 0.5 + (vUv - 0.5) * uScale + uShift;
  vec2 s = texture(uState, p).xy;
  float n = texture(uState, p - vec2(uTexelS.x, 0.0)).x + texture(uState, p + vec2(uTexelS.x, 0.0)).x
          + texture(uState, p - vec2(0.0, uTexelS.y)).x + texture(uState, p + vec2(0.0, uTexelS.y)).x;
  float next = (n * 0.5 - s.y) * uDamp;
  float inside = step(0.0, p.x) * step(p.x, 1.0) * step(0.0, p.y) * step(p.y, 1.0);
  float open = inside * (1.0 - solid(vUv));
  o = vec4(next * open, s.x * open, 0.0, 1.0);
}`;

// For display only: carry the liquid a few cells into the walls, from the nearest open cells, so
// the colour runs right up to each card's edge and into its rounded corners instead of fading to
// dark where the square, half-resolution wall map begins. Alpha marks cells that have a value.
const EXTEND = `${HEAD}
uniform sampler2D uSrc; uniform float uFirst; uniform vec2 uTexel;
vec4 S(vec2 uv) { vec4 v = texture(uSrc, uv); return vec4(v.rgb, uFirst > 0.5 ? 1.0 - solid(uv) : v.a); }
void main() {
  vec4 c = S(vUv);
  if (c.a > 0.5) { o = vec4(c.rgb, 1.0); return; }
  vec3 acc = vec3(0.0);
  float w = 0.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      if (i == 0 && j == 0) continue;
      vec4 n = S(vUv + vec2(float(i), float(j)) * uTexel);
      acc += n.rgb * n.a;
      w += n.a;
    }
  }
  o = w > 0.0 ? vec4(acc / w, 1.0) : vec4(0.0);
}`;

const SHOW_INK = `${HEAD}${NOISE}
uniform sampler2D uDye;
uniform vec2 uTexel;
uniform float uDebug;
void main() {
  vec4 s = texture(uDye, vUv);
  float d = max(s.r, 0.0);
  // Each stroke carries a tint in g (scaled by its amount): leaning magenta or blue, so trails
  // that swirl together marble instead of reading as one flat violet.
  float tint = clamp(s.g / max(d, 0.02), -1.0, 1.0);
  // A wide, soft average for a glow around the ink (no fine slopes, so no speckle).
  vec2 e = uTexel * 7.0;
  float halo = (texture(uDye, vUv + vec2(e.x, 0.0)).r + texture(uDye, vUv - vec2(e.x, 0.0)).r
              + texture(uDye, vUv + vec2(0.0, e.y)).r + texture(uDye, vUv - vec2(0.0, e.y)).r
              + texture(uDye, vUv + e).r + texture(uDye, vUv - e).r
              + texture(uDye, vUv + vec2(e.x, -e.y)).r + texture(uDye, vUv + vec2(-e.x, e.y)).r) / 8.0;
  // One brightness rule everywhere: nothing depends on where the walls are, so corners and
  // crossings can't come out as squares.
  float a = 1.0 - exp(-d * 2.2);
  vec3 magenta = vec3(0.72, 0.32, 0.90);
  vec3 blue = vec3(0.40, 0.44, 1.0);
  vec3 indigo = vec3(0.17, 0.10, 0.38);
  vec3 body = mix(violet, tint > 0.0 ? magenta : blue, smoothstep(0.1, 0.8, abs(tint)) * 0.85);
  vec3 col = baseAt(worldAt(vUv));
  col += body * (1.0 - exp(-max(halo, 0.0) * 1.4)) * 0.07;
  // Thin wisps are deep indigo, the body is the stroke's colour, the densest cores glow lilac.
  col = mix(col, mix(indigo, body * 0.8, smoothstep(0.1, 0.45, a)), smoothstep(0.02, 0.18, a));
  col = mix(col, body, smoothstep(0.35, 0.75, a) * 0.9);
  col = mix(col, lilac, smoothstep(0.88, 1.0, a) * 0.3);
  o = vec4(col, 1.0);
  // Debug views (?bgdebug=): 1 wall map, 2 liquid amount, 3 final colour.
  if (uDebug > 0.5 && uDebug < 1.5) o = vec4(vec3(solid(vUv)), 1.0);
  if (uDebug > 1.5 && uDebug < 2.5) o = vec4(vec3(clamp(d, 0.0, 1.0)), 1.0);
}`;

const SHOW_SURFACE = `${HEAD}${NOISE}
uniform sampler2D uState;
void main() {
  float h = texture(uState, vUv).x;
  float dx = texture(uState, vR).x - texture(uState, vL).x;
  float dy = texture(uState, vT).x - texture(uState, vB).x;
  vec3 n = normalize(vec3(-dx * 3.0, -dy * 3.0, 1.0));
  vec2 w = worldAt(vUv) + n.xy * 60.0;
  vec3 col = baseAt(w);
  float slope = length(n.xy);
  vec3 L = normalize(vec3(-0.4, 0.55, 1.0));
  float spec = pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, 1.0)), 0.0), 60.0);
  col = mix(col, violet, clamp(slope * 1.6 + max(h, 0.0) * 0.3, 0.0, 0.75));
  col += lilac * spec * clamp(slope * 8.0, 0.0, 1.0) * 0.7;
  o = vec4(col, 1.0);
}`;

type Program = { prog: WebGLProgram; u: (name: string) => WebGLUniformLocation | null };
type Target = { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number };
type Double = { read: Target; write: Target; swap: () => void };

export function runFluid(
  canvas: HTMLCanvasElement,
  cameraRef: RefObject<Camera>,
  paramsRef: RefObject<FieldParams>,
  kind: SimKind,
  solidsRef?: RefObject<Rect[] | null>,
): (() => void) | null {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) return null;

  const shaders: WebGLShader[] = [];
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.warn('[fluid]', gl.getShaderInfoLog(s));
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
    advect: program(ADVECT),
    divergence: program(DIVERGENCE),
    curl: program(CURL),
    vorticity: program(VORTICITY),
    pressure: program(PRESSURE),
    gradient: program(GRADIENT),
    scale: program(SCALE),
    splat: program(SPLAT),
    wave: program(WAVE),
    showInk: program(SHOW_INK),
    extend: program(EXTEND),
    showSurface: program(SHOW_SURFACE),
  };
  if (programs.some((p) => !gl.getProgramParameter(p, gl.LINK_STATUS))) return null;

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
    gl.clearColor(0, 0, 0, 1);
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

  let unit = 0;
  const bindTex = (p: Program, name: string, t: Target) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    gl.uniform1i(p.u(name), unit);
    unit++;
  };
  const bind = (p: Program, texelW: number, texelH: number) => {
    gl.useProgram(p.prog);
    gl.uniform2f(p.u('uTexel'), 1 / texelW, 1 / texelH);
    unit = 0;
    bindTex(p, 'uSolid', solidMap);
  };

  // The cards that are walls this frame, drawn into solidMap with scissored clears. Each is
  // pulled in so the seam between two cards stays at least ~2.5 cells open at any zoom.
  const drawSolids = (cam: Camera) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, solidMap.fbo);
    gl.viewport(0, 0, solidMap.w, solidMap.h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const rects = solidsRef?.current;
    if (!rects?.length) return;
    const k = solidMap.w / W;
    const z = cam.zoom;
    const gapCells = GRID.GAP * z * k;
    const inset = Math.max(0.5, (2.5 - gapCells) / 2);
    gl.enable(gl.SCISSOR_TEST);
    gl.clearColor(1, 0, 0, 1);
    const demoDim = new URLSearchParams(window.location.search).get('bgdemo') === 'dim';
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (demoDim && i % 3 === 0) continue;
      const x0 = ((r.x + cam.x) * z + W / 2) * k + inset;
      const y0 = ((r.y + cam.y) * z + H / 2) * k + inset;
      const x1 = x0 + r.width * z * k - inset * 2;
      const y1 = y0 + r.height * z * k - inset * 2;
      if (x1 < 0 || y1 < 0 || x0 > solidMap.w || y0 > solidMap.h || x1 <= x0 || y1 <= y0) continue;
      const sx = Math.round(x0);
      const sy = Math.round(solidMap.h - y1);
      gl.scissor(sx, sy, Math.max(1, Math.round(x1) - sx), Math.max(1, Math.round(solidMap.h - y0) - sy));
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 1);
  };
  const blit = (to: Target | null) => {
    if (to) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
      gl.viewport(0, 0, to.w, to.h);
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  // Sim state, rebuilt when the canvas changes size.
  let W = 0;
  let H = 0;
  let ext: Double, vel: Double, dye: Double, pressure: Double, divergence: Target, curl: Target, state: Double, solidMap: Target;
  const build = (w: number, h: number) => {
    freeTargets();
    W = w;
    H = h;
    // Half resolution, so a 6px seam between cards is a channel a few cells wide.
    const sw = Math.max(32, Math.round(w / 2));
    const sh = Math.max(32, Math.round(h / 2));
    solidMap = target(sw, sh);
    ext = double(sw, sh);
    if (kind === 'ink') {
      vel = double(sw, sh);
      pressure = double(sw, sh);
      divergence = target(sw, sh);
      curl = target(sw, sh);
      dye = double(sw, sh);
    } else {
      state = double(sw, sh);
    }
  };

  const splat = (into: Double, x: number, y: number, value: [number, number, number, number], radiusPx: number, radial = 0) => {
    const p = P.splat;
    bind(p, into.read.w, into.read.h);
    bindTex(p, 'uTarget', into.read);
    gl.uniform2f(p.u('uPoint'), x / W, 1 - y / H);
    gl.uniform4f(p.u('uValue'), ...value);
    gl.uniform1f(p.u('uRadius'), (radiusPx / H) ** 2);
    gl.uniform1f(p.u('uAspect'), W / H);
    gl.uniform1f(p.u('uRadial'), radial);
    blit(into.write);
    into.swap();
  };

  const pointer = { x: 0, y: 0, lx: 0, ly: 0, inside: false, seen: false, clicks: [] as { x: number; y: number }[] };
  let lastCam: Camera | null = null;

  const stepInk = (dt: number, scale: number, shift: [number, number], prm: FieldParams, zoom: number) => {
    const sw = vel.read.w;
    const sh = vel.read.h;
    const tempo = prm.tempo;
    // curl → vorticity → divergence → pressure → subtract → advect
    bind(P.curl, sw, sh);
    bindTex(P.curl, 'uVelocity', vel.read);
    blit(curl);
    bind(P.vorticity, sw, sh);
    bindTex(P.vorticity, 'uVelocity', vel.read);
    bindTex(P.vorticity, 'uCurl', curl);
    gl.uniform1f(P.vorticity.u('uCurlAmt'), 6 + tempo * 26);
    gl.uniform1f(P.vorticity.u('uDt'), dt);
    blit(vel.write);
    vel.swap();
    bind(P.divergence, sw, sh);
    bindTex(P.divergence, 'uVelocity', vel.read);
    blit(divergence);
    bind(P.scale, sw, sh);
    bindTex(P.scale, 'uSource', pressure.read);
    gl.uniform1f(P.scale.u('uValue'), 0.8);
    blit(pressure.write);
    pressure.swap();
    for (let i = 0; i < 26; i++) {
      bind(P.pressure, sw, sh);
      bindTex(P.pressure, 'uPressure', pressure.read);
      bindTex(P.pressure, 'uDivergence', divergence);
      blit(pressure.write);
      pressure.swap();
    }
    bind(P.gradient, sw, sh);
    bindTex(P.gradient, 'uPressure', pressure.read);
    bindTex(P.gradient, 'uVelocity', vel.read);
    blit(vel.write);
    vel.swap();
    // Ink is viscous (velocity dies quickly, dye lingers); mercury keeps its momentum and clears faster.
    const velRate = 1.6 - tempo * 1.2;
    const dyeRate = 0.45 + tempo * 0.9;
    bind(P.advect, sw, sh);
    bindTex(P.advect, 'uVelocity', vel.read);
    bindTex(P.advect, 'uSource', vel.read);
    gl.uniform2f(P.advect.u('uVelTexel'), 1 / sw, 1 / sh);
    gl.uniform1f(P.advect.u('uDt'), dt);
    gl.uniform1f(P.advect.u('uDecay'), 1 / (1 + velRate * dt));
    gl.uniform1f(P.advect.u('uScale'), scale);
    gl.uniform2f(P.advect.u('uShift'), shift[0], shift[1]);
    blit(vel.write);
    vel.swap();
    bind(P.advect, dye.read.w, dye.read.h);
    bindTex(P.advect, 'uVelocity', vel.read);
    bindTex(P.advect, 'uSource', dye.read);
    gl.uniform2f(P.advect.u('uVelTexel'), 1 / sw, 1 / sh);
    gl.uniform1f(P.advect.u('uDt'), dt);
    gl.uniform1f(P.advect.u('uDecay'), 1 / (1 + dyeRate * dt));
    gl.uniform1f(P.advect.u('uScale'), scale);
    gl.uniform2f(P.advect.u('uShift'), shift[0], shift[1]);
    blit(dye.write);
    dye.swap();

    // Wide enough to reach the seams around the card under the pointer: the stroke pushes
    // that liquid along and outward, and lights it.
    const radius = (70 + prm.reach * 110) * Math.min(1.4, Math.max(0.6, zoom));
    const dx = pointer.x - pointer.lx;
    const dy = pointer.y - pointer.ly;
    const moved = Math.hypot(dx, dy);
    if (pointer.inside && pointer.seen && moved > 0.5) {
      const k = (sw / W) / Math.max(dt, 1 / 120);
      const push = Math.min(160, moved * 6);
      splat(vel, pointer.x, pointer.y, [dx * k * 0.6, -dy * k * 0.6, 0, 0], radius, push);
      // The tint drifts slowly between magenta and blue, so each stroke has its own colour.
      const amount = Math.min(0.35, 0.04 + moved * 0.004);
      const tint = Math.sin(performance.now() * 0.0006) * 0.9;
      splat(dye, pointer.x, pointer.y, [amount, amount * tint, 0, 0], radius * 0.8);
    }
    if (new URLSearchParams(window.location.search).get('bgdemo')?.includes('flood')) splat(dye, W / 2, H / 2, [0.05, 0, 0, 0], W * 2);
    for (const c of pointer.clicks) {
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        splat(vel, c.x, c.y, [Math.cos(a) * 260, Math.sin(a) * 260, 0, 0], radius * 0.6);
      }
      splat(vel, c.x, c.y, [0, 0, 0, 0], radius * 1.4, 500);
      splat(dye, c.x, c.y, [1.6, 1.6 * (Math.random() * 2 - 1), 0, 0], radius * 1.2);
    }
  };

  const stepSurface = (scale: number, shift: [number, number], prm: FieldParams, zoom: number) => {
    const sw = state.read.w;
    const sh = state.read.h;
    const steps = 1 + Math.round(prm.tempo * 3);
    const damp = 0.962 + prm.reach * 0.024;
    const radius = (8 + prm.reach * 10) * Math.min(1.4, Math.max(0.6, zoom)) * (solidsRef?.current?.length ? 3 : 1);
    const dx = pointer.x - pointer.lx;
    const dy = pointer.y - pointer.ly;
    const moved = Math.hypot(dx, dy);
    if (pointer.inside && pointer.seen && moved > 0.5) {
      // Push the surface down along the stroke: a wake behind the pointer.
      const n = Math.min(6, Math.ceil(moved / radius));
      for (let i = 1; i <= n; i++) {
        const f = i / n;
        splat(state, pointer.lx + dx * f, pointer.ly + dy * f, [-Math.min(0.3, 0.05 + moved * 0.0025), 0, 0, 0], radius);
      }
    }
    for (const c of pointer.clicks) splat(state, c.x, c.y, [-2.2, 0, 0, 0], radius * 2.2);
    for (let i = 0; i < steps; i++) {
      bind(P.wave, sw, sh);
      bindTex(P.wave, 'uState', state.read);
      gl.uniform2f(P.wave.u('uTexelS'), 1 / sw, 1 / sh);
      gl.uniform1f(P.wave.u('uDamp'), damp);
      gl.uniform1f(P.wave.u('uScale'), i === 0 ? scale : 1);
      gl.uniform2f(P.wave.u('uShift'), i === 0 ? shift[0] : 0, i === 0 ? shift[1] : 0);
      blit(state.write);
      state.swap();
    }
  };

  const show = (cam: Camera, now: number, prm: FieldParams) => {
    const p = kind === 'ink' ? P.showInk : P.showSurface;
    let src = kind === 'surface' ? state.read : dye.read;
    const noExt = new URLSearchParams(window.location.search).has('noext');
    for (let i = 0; i < (noExt ? 0 : 6); i++) {
      bind(P.extend, src.w, src.h);
      bindTex(P.extend, 'uSrc', src);
      gl.uniform1f(P.extend.u('uFirst'), i === 0 ? 1 : 0);
      blit(ext.write);
      ext.swap();
      src = ext.read;
    }
    bind(p, src.w, src.h);
    bindTex(p, kind === 'surface' ? 'uState' : 'uDye', src);
    gl.uniform2f(p.u('uCss'), W, H);
    gl.uniform2f(p.u('uCam'), cam.x, cam.y);
    gl.uniform1f(p.u('uZoom'), cam.zoom);
    gl.uniform1f(p.u('uTime'), now / 1000);
    gl.uniform1f(p.u('uAmbient'), prm.ambient);
    gl.uniform1f(p.u('uDebug'), DEBUG_VIEWS.indexOf(new URLSearchParams(window.location.search).get('bgdebug') ?? '') + 1);
    blit(null);
  };

  let raf = 0;
  let hold = 0;
  let last = 0;
  let stopped = false;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  // Test hook: ?bgdemo moves a fake pointer in loops and lifts the field above the cards.
  const demo = new URLSearchParams(window.location.search).has('bgdemo');
  // ?bgdebug=… lays the field over the cards at half opacity, to check it lines up with them.
  if (new URLSearchParams(window.location.search).has('bgdebug')) {
    canvas.style.position = 'fixed';
    canvas.style.zIndex = '50';
    canvas.style.opacity = '0.55';
  } else if (demo && new URLSearchParams(window.location.search).get('bgdemo')?.includes('nolift') !== true) {
    canvas.style.position = 'fixed';
    canvas.style.zIndex = '50';
  }

  const frame = (now: number) => {
    if (stopped) return;
    if (document.hidden || document.querySelector('[aria-modal="true"]')) {
      hold = window.setTimeout(() => {
        raf = requestAnimationFrame(frame);
      }, 300);
      last = 0;
      return;
    }
    const cam = cameraRef.current;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (cam && w > 0 && h > 0) {
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      if (w !== W || h !== H) build(w, h);
      const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60;
      last = now;
      // Where each pixel's board point was last frame, in uv: the sim follows the camera.
      let scale = 1;
      let shift: [number, number] = [0, 0];
      if (lastCam) {
        const z0 = lastCam.zoom;
        scale = z0 / cam.zoom;
        shift = [((lastCam.x - cam.x) * z0) / W, (-(lastCam.y - cam.y) * z0) / H];
      }
      lastCam = { x: cam.x, y: cam.y, zoom: cam.zoom };
      if (demo) {
        const a = now / 1000;
        pointer.x = W * (0.5 + 0.3 * Math.sin(a * 1.3));
        pointer.y = H * (0.5 + 0.28 * Math.sin(a * 2.1 + 0.6));
        pointer.inside = true;
        if (!pointer.seen) {
          pointer.lx = pointer.x;
          pointer.ly = pointer.y;
          pointer.seen = true;
        }
      }
      const prm = paramsRef.current ?? { tempo: 0.5, reach: 0.5, ambient: 0.4 };
      drawSolids(cam);
      if (reduced.matches) {
        pointer.clicks.length = 0;
      } else if (kind !== 'surface') {
        stepInk(dt, scale, shift, prm, cam.zoom);
      } else {
        stepSurface(scale, shift, prm, cam.zoom);
      }
      pointer.lx = pointer.x;
      pointer.ly = pointer.y;
      pointer.clicks.length = 0;
      show(cam, reduced.matches ? 8000 : now, prm);
    }
    raf = requestAnimationFrame(frame);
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
    for (const p of programs) gl.deleteProgram(p);
    for (const s of shaders) gl.deleteShader(s);
    gl.deleteBuffer(buffer);
  };
}
