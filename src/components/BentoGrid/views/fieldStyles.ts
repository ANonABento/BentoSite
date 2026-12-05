/*
 * Experiment: alternative looks for the tray walls. Each style is a GLSL body
 * that sets `col` from `world` (board units), `screen` (CSS px), `z` (zoom),
 * `t` (seconds), `ptr` (screen offset from the pointer) and `near` (0..1 pointer
 * falloff, wide). Pick one with ?bg=<id> or the switcher.
 */

export const PRELUDE = `
#extension GL_OES_standard_derivatives : enable
precision highp float;
uniform vec2 uCss;
uniform float uDpr;
uniform vec2 uCam;
uniform float uZoom;
uniform float uTime;
uniform vec2 uPointer;
uniform float uPoint;
uniform float uMotion;
uniform vec2 uVel;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 345.45));
  p += dot(p, p + 34.345);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec2(1.7, 9.2);
    a *= 0.5;
  }
  return v;
}
float thread(float x) { return pow(max(x, 0.0), 2.0); }

void main() {
  vec2 frag = vec2(gl_FragCoord.x, uCss.y * uDpr - gl_FragCoord.y);
  vec2 screen = frag / uDpr;
  float z = max(uZoom, 0.001);
  vec2 world = (screen - uCss * 0.5) / z - uCam;
  float t = uTime;
  vec2 ptr = screen - uPointer;
  float near = uPoint * exp(-dot(ptr, ptr) / (420.0 * 420.0));
  vec3 wall = vec3(0.1647, 0.1412, 0.1294);
  vec3 col = wall;
`;

export const POSTLUDE = `
  gl_FragColor = vec4(col, 1.0);
}
`;

export type FieldStyle = { id: string; name: string; note: string; body: string };

export const FIELD_STYLES: FieldStyle[] = [
  {
    id: 'current',
    name: 'Violet current',
    note: 'What ships now: warped violet threads, parted by the pointer.',
    body: `
  vec2 p = world * 0.0042;
  p += uVel / z * 0.00035;
  float push = uPoint * exp(-dot(ptr, ptr) / (520.0 * 520.0));
  p -= ptr / z * 0.0042 * push * 0.58;
  vec2 drift = vec2(t * 0.055, t * 0.038);
  float wx = fbm(p * 0.72 + drift);
  float wy = fbm(p * 0.72 - drift.yx + vec2(4.2, 1.3));
  vec2 q = p + (vec2(wx, wy) - 0.5) * (1.7 + uMotion * 0.8);
  float s1 = sin(dot(q, vec2(5.2, 1.15)) - t * 0.62);
  float s2 = sin(dot(q, vec2(-1.25, 4.6)) + t * 0.48);
  float s3 = sin(dot(q, vec2(3.1, -3.4)) + t * 0.33 + (wx - 0.5) * 2.4);
  float veins = thread(s1) * 0.72 + thread(s2) * 0.62 + thread(s3) * 0.5;
  float breath = 0.78 + 0.22 * sin(t * 0.85 + q.x * 0.7 + q.y);
  vec3 quiet = vec3(0.30, 0.17, 0.46);
  vec3 seam = vec3(0.62, 0.45, 0.98);
  float tone = clamp(0.35 + 0.65 * wy, 0.0, 1.0);
  col = mix(wall, quiet, tone);
  col = mix(col, seam, clamp(veins, 0.0, 1.0) * breath);
`,
  },
  {
    id: 'quiet',
    name: 'Quiet tray',
    note: 'Flat wall colour, film grain, a soft warm light that follows the pointer. Lets the cards do the talking.',
    body: `
  float grain = hash(floor(screen) + fract(t * 7.0) * 91.0) - 0.5;
  float lit = uPoint * exp(-dot(ptr, ptr) / (360.0 * 360.0));
  float slow = fbm(world * 0.0012 + t * 0.01) - 0.5;
  col = wall * (0.86 + slow * 0.25);
  col += vec3(0.95, 0.55, 0.30) * lit * 0.13;
  col += grain * 0.035;
`,
  },
  {
    id: 'dots',
    name: 'Dot grid',
    note: 'A canvas-app dot grid locked to the board (Figma/tldraw). Dots near the pointer swell and light up.',
    body: `
  float spacing = 22.0;
  vec2 f = (fract(world / spacing) - 0.5) * spacing * z;
  float d = length(f);
  float lit = uPoint * exp(-dot(ptr, ptr) / (150.0 * 150.0));
  float r = 1.05 + lit * 1.9;
  float dotm = 1.0 - smoothstep(r - 0.7, r + 0.7, d);
  float fadeZoom = smoothstep(5.0, 11.0, spacing * z);
  vec2 major = abs(fract(world / (spacing * 8.0) + 0.5) - 0.5) * spacing * 8.0 * z;
  float line = 1.0 - smoothstep(0.0, 1.0, min(major.x, major.y));
  col = wall * 0.82;
  col = mix(col, vec3(0.36, 0.32, 0.30), line * 0.35);
  col = mix(col, mix(vec3(0.42, 0.37, 0.34), vec3(0.72, 0.58, 1.0), lit), dotm * fadeZoom * (0.7 + lit * 0.3));
`,
  },
  {
    id: 'topo',
    name: 'Topographic',
    note: 'Contour lines over slowly shifting terrain; every fifth line is an index line. The pointer raises a hill.',
    body: `
  vec2 p = world * 0.0021;
  float h = fbm(p + vec2(t * 0.012, -t * 0.008)) * 1.4 + fbm(p * 2.3 - t * 0.01) * 0.25;
  h += uPoint * exp(-dot(ptr, ptr) / (300.0 * 300.0)) * 0.35;
  float lv = h * 14.0;
  float w = fwidth(lv);
  float fl = abs(fract(lv) - 0.5);
  float line = 1.0 - smoothstep(0.0, w * 1.1, 0.5 - fl);
  float idx = step(4.5, mod(floor(lv + 0.5), 5.0));
  vec3 base = mix(wall * 0.8, vec3(0.20, 0.15, 0.24), smoothstep(0.3, 1.1, h));
  col = base;
  col = mix(col, vec3(0.46, 0.36, 0.66), line * (0.45 + idx * 0.45));
`,
  },
  {
    id: 'aurora',
    name: 'Aurora',
    note: 'Big soft mesh-gradient clouds, violet into ember, drifting. No lines at all.',
    body: `
  vec2 p = world * 0.0011;
  float a = fbm(p + vec2(t * 0.02, t * 0.013));
  float b = fbm(p * 1.3 + vec2(-t * 0.015, t * 0.021) + 7.3);
  float c = fbm(p * 0.7 + vec2(a, b) * 1.5 + t * 0.01);
  vec3 indigo = vec3(0.12, 0.08, 0.22);
  vec3 violet = vec3(0.42, 0.25, 0.70);
  vec3 ember = vec3(0.62, 0.28, 0.14);
  col = wall * 0.7;
  col = mix(col, indigo, smoothstep(0.25, 0.65, a));
  col = mix(col, violet, smoothstep(0.42, 0.75, c) * 0.9);
  col = mix(col, ember, smoothstep(0.5, 0.8, b) * 0.7);
  col += vec3(0.5, 0.35, 0.9) * near * 0.12;
  col += (hash(floor(screen) + fract(t) * 37.0) - 0.5) * 0.025;
`,
  },
  {
    id: 'phosphor',
    name: 'Phosphor',
    note: 'The CRT motif: scanlines, a slow rolling bar and violet phosphor bloom, brighter around the pointer.',
    body: `
  vec2 p = world * 0.003;
  float glow = fbm(p + vec2(0.0, t * 0.05));
  float scan = 0.82 + 0.18 * sin(screen.y * 3.14159 / 1.5);
  float roll = smoothstep(0.0, 0.08, fract(screen.y / uCss.y * 0.6 - t * 0.07)) * (1.0 - smoothstep(0.08, 0.2, fract(screen.y / uCss.y * 0.6 - t * 0.07)));
  vec3 phos = vec3(0.55, 0.40, 0.95);
  col = vec3(0.07, 0.055, 0.075);
  col += phos * (smoothstep(0.35, 0.8, glow) * 0.28 + near * 0.22 + roll * 0.05);
  col *= scan;
  col += (hash(floor(screen) + fract(t * 9.0) * 51.0) - 0.5) * 0.04;
`,
  },
  {
    id: 'urushi',
    name: 'Urushi lacquer',
    note: 'Deep red-black lacquer with a faint brushed surface; the pointer is a lamp and you see its glossy reflection.',
    body: `
  vec2 p = world * 0.006;
  float e = 0.02;
  float h0 = fbm(p * vec2(0.35, 2.2));
  float hx = fbm((p + vec2(e, 0.0)) * vec2(0.35, 2.2));
  float hy = fbm((p + vec2(0.0, e)) * vec2(0.35, 2.2));
  vec3 n = normalize(vec3((h0 - hx) * 1.6, (h0 - hy) * 1.6, 1.0));
  vec3 L = normalize(vec3(-ptr / 380.0, 1.0));
  vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
  float spec = pow(max(dot(n, H), 0.0), 60.0) * uPoint;
  float sheen = pow(max(dot(n, H), 0.0), 8.0) * uPoint * exp(-dot(ptr, ptr) / (600.0 * 600.0));
  vec3 lac = mix(vec3(0.09, 0.03, 0.03), vec3(0.17, 0.05, 0.04), h0);
  col = lac + vec3(1.0, 0.72, 0.5) * (spec * 0.35 + sheen * 0.12);
`,
  },
  {
    id: 'hinoki',
    name: 'Dark wood',
    note: 'A walnut bento box: long grain and growth rings in world space, a soft sheen near the pointer.',
    body: `
  vec2 p = world * vec2(0.0016, 0.012);
  float warp = fbm(p * vec2(1.0, 0.3)) * 2.6;
  float rings = fract((p.y + warp) * 3.0);
  float ringLine = smoothstep(0.0, 0.25, rings) * (1.0 - smoothstep(0.55, 1.0, rings));
  float fibre = noise(world * vec2(0.02, 0.6)) * 0.5 + noise(world * vec2(0.05, 1.4)) * 0.5;
  vec3 dark = vec3(0.11, 0.07, 0.05);
  vec3 light = vec3(0.24, 0.15, 0.10);
  col = mix(dark, light, ringLine * 0.75 + fibre * 0.25);
  col += vec3(0.9, 0.6, 0.35) * near * 0.07;
`,
  },
  {
    id: 'caustics',
    name: 'Caustics',
    note: 'Light through moving water, in violet, as if the tray sat at the bottom of a shallow pool.',
    body: `
  vec2 p = world * 0.0045 - 250.0;
  vec2 i = p;
  float c = 1.0;
  float inten = 0.005;
  for (int n = 0; n < 5; n++) {
    float tt = t * 0.18 * (1.0 - (3.5 / float(n + 1)));
    i = p + vec2(cos(tt - i.x) + sin(tt + i.y), sin(tt - i.y) + cos(tt + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + tt) / inten), p.y / (cos(i.y + tt) / inten)));
  }
  c /= 5.0;
  c = 1.17 - pow(c, 1.4);
  float k = clamp(pow(abs(c), 8.0), 0.0, 1.0);
  col = mix(vec3(0.09, 0.07, 0.12), vec3(0.16, 0.12, 0.24), fbm(world * 0.002));
  col += vec3(0.55, 0.42, 0.95) * clamp(k, 0.0, 1.0) * (0.35 + near * 0.4);
`,
  },
];

export const DEFAULT_STYLE = 'current';

export function styleSource(id: string) {
  const style = FIELD_STYLES.find((s) => s.id === id) ?? FIELD_STYLES[0];
  return PRELUDE + style.body + POSTLUDE;
}
