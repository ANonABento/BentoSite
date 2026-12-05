/*
 * Experiment: purple looks for the tray walls, driven by the pointer. The
 * pointer drops ripples into the board as it moves (a click drops a big one);
 * each is a world position, a start time and a strength in `uDrops`, so they
 * stay put when the board pans. Each style is a GLSL body that sets `col`
 * from `world` (board units), `screen` (CSS px), `z` (zoom), `t` (seconds),
 * `ptr` (screen offset from the pointer), `near` (0..1 pointer falloff) and the
 * helpers `wave` (ripple height) and `trail` (where the pointer has just been).
 * Pick one with ?bg=<id>, the 1-9 keys or the switcher.
 */

export const DROPS = 16;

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
uniform vec4 uDrops[${DROPS}];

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

// Rings spreading out from each drop: a short wave packet that travels at
// 'speed' board units a second and fades with age and distance.
float wave(vec2 w, float t) {
  float h = 0.0;
  for (int i = 0; i < ${DROPS}; i++) {
    vec4 d = uDrops[i];
    float age = t - d.z;
    if (d.w <= 0.0 || age < 0.0 || age > 3.2) continue;
    float r = length(w - d.xy);
    float x = r - age * 230.0;
    float env = exp(-x * x / 9000.0) * exp(-age * 1.15) * d.w / (1.0 + r * 0.004);
    h += sin(x * 0.075) * env;
  }
  return h;
}

// A soft glow where the pointer has just been, fading over a second or so.
float trail(vec2 w, float t) {
  float g = 0.0;
  for (int i = 0; i < ${DROPS}; i++) {
    vec4 d = uDrops[i];
    float age = t - d.z;
    if (d.w <= 0.0 || age < 0.0 || age > 2.5) continue;
    vec2 o = w - d.xy;
    g += exp(-dot(o, o) / 14000.0) * exp(-age * 1.6) * min(d.w, 1.0);
  }
  return min(g, 1.5);
}

void main() {
  vec2 frag = vec2(gl_FragCoord.x, uCss.y * uDpr - gl_FragCoord.y);
  vec2 screen = frag / uDpr;
  float z = max(uZoom, 0.001);
  vec2 world = (screen - uCss * 0.5) / z - uCam;
  float t = uTime;
  vec2 ptr = screen - uPointer;
  float near = uPoint * exp(-dot(ptr, ptr) / (420.0 * 420.0));
  vec3 deep = vec3(0.10, 0.065, 0.16);
  vec3 plum = vec3(0.24, 0.14, 0.40);
  vec3 violet = vec3(0.62, 0.45, 0.98);
  vec3 lilac = vec3(0.88, 0.80, 1.0);
  vec3 col = deep;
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
    note: 'What ships now, for reference: warped violet threads everywhere, parted by the pointer.',
    body: `
  vec3 wall = vec3(0.1647, 0.1412, 0.1294);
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
  float tone = clamp(0.35 + 0.65 * wy, 0.0, 1.0);
  col = mix(wall, vec3(0.30, 0.17, 0.46), tone);
  col = mix(col, violet, clamp(veins, 0.0, 1.0) * breath);
`,
  },
  {
    id: 'ripple',
    name: 'Ripple',
    note: 'A still purple pool. The pointer drags rings through it; crests catch the light and run along the seams.',
    body: `
  float amb = fbm(world * 0.0016 + vec2(t * 0.015, -t * 0.01));
  col = mix(deep, plum, amb * 0.7);
  float h = wave(world, t);
  float slope = length(vec2(dFdx(h), dFdy(h))) * z;
  col = mix(col, violet, clamp(h * 0.75, 0.0, 1.0));
  col *= 1.0 - clamp(-h, 0.0, 1.0) * 0.4;
  col += lilac * smoothstep(0.03, 0.09, slope) * clamp(abs(h) * 2.0, 0.0, 1.0) * 0.35;
`,
  },
  {
    id: 'cascade',
    name: 'Cascade',
    note: 'A dim violet dot grid. Each ripple lights the dots it passes, one ring of dots after another.',
    body: `
  col = mix(deep, plum, fbm(world * 0.0016 + t * 0.01) * 0.5);
  float s = 20.0;
  vec2 cell = (floor(world / s) + 0.5) * s;
  float h = wave(cell, t);
  float g = trail(cell, t);
  float lit = clamp(max(h, 0.0) * 1.3 + g * 0.45, 0.0, 1.0);
  float d = length(world - cell) * z;
  float r = (1.0 + lit * 2.6) * min(z * 1.2, 1.4);
  float dotm = 1.0 - smoothstep(r - 0.7, r + 0.7, d);
  float fade = smoothstep(5.0, 10.0, s * z);
  col = mix(col, mix(plum * 1.5, lilac, lit), dotm * fade * (0.55 + lit * 0.45));
  col += violet * lit * 0.12;
`,
  },
  {
    id: 'wake',
    name: 'Wake',
    note: 'The violet current, asleep until the pointer passes: threads wake up and glow in its wake, bent by its ripples.',
    body: `
  vec2 p = world * 0.0042;
  float g = trail(world, t);
  float h = wave(world, t);
  vec2 drift = vec2(t * 0.05, t * 0.035);
  float wx = fbm(p * 0.72 + drift);
  float wy = fbm(p * 0.72 - drift.yx + vec2(4.2, 1.3));
  vec2 q = p + (vec2(wx, wy) - 0.5) * 1.7 + h * 0.07;
  float s1 = sin(dot(q, vec2(5.2, 1.15)) - t * (0.6 + g * 1.4));
  float s2 = sin(dot(q, vec2(-1.25, 4.6)) + t * (0.45 + g * 1.2));
  float veins = thread(s1) * 0.7 + thread(s2) * 0.6;
  float awake = 0.16 + g * 0.95 + near * 0.15;
  col = mix(deep, plum, wy * 0.8);
  col = mix(col, violet, clamp(veins * awake, 0.0, 1.0));
  col += lilac * clamp(veins * g - 0.5, 0.0, 1.0) * 0.4;
`,
  },
  {
    id: 'mesh',
    name: 'Shock mesh',
    note: 'A faint violet grid, like a stretched net. Ripples bend the lines as they pass and the bent lines glow.',
    body: `
  col = mix(deep, plum, fbm(world * 0.0015 + t * 0.01) * 0.55);
  float e = 3.0;
  float h = wave(world, t);
  float hx = wave(world + vec2(e, 0.0), t) - h;
  float hy = wave(world + vec2(0.0, e), t) - h;
  vec2 w2 = world + vec2(hx, hy) / e * 140.0;
  float s = 40.0;
  vec2 gd = abs(fract(w2 / s + 0.5) - 0.5) * s * z;
  float px = min(gd.x, gd.y);
  float energy = clamp(abs(h) * 1.4, 0.0, 1.0);
  float line = 1.0 - smoothstep(0.0, 1.0 + energy * 1.2, px);
  float fade = smoothstep(6.0, 14.0, s * z);
  col = mix(col, mix(plum * 1.6, lilac, energy), line * fade * (0.4 + energy * 0.6));
  col += violet * energy * 0.1;
`,
  },
  {
    id: 'bloom',
    name: 'Bloom',
    note: 'Soft violet clouds that drift slowly; the pointer stirs them and leaves a glowing bloom with thin rings fanning out.',
    body: `
  vec2 p = world * 0.0012;
  float g = trail(world, t);
  float h = wave(world, t);
  float a = fbm(p + vec2(t * 0.018, t * 0.012) + h * 0.06);
  float c = fbm(p * 0.8 + vec2(a, -a) * 1.4 + t * 0.01 + g * 0.3);
  col = mix(deep, plum, smoothstep(0.25, 0.7, a));
  col = mix(col, violet * 0.8, smoothstep(0.5, 0.82, c) * 0.7);
  col = mix(col, violet, clamp(g * 0.55, 0.0, 1.0));
  float ring = smoothstep(0.55, 0.95, h) ;
  col += lilac * ring * 0.4;
  col += (hash(floor(screen) + fract(t) * 37.0) - 0.5) * 0.02;
`,
  },
];

export const DEFAULT_STYLE = 'ripple';

export function styleSource(id: string) {
  const style = FIELD_STYLES.find((s) => s.id === id) ?? FIELD_STYLES[0];
  return PRELUDE + style.body + POSTLUDE;
}
