/*
 * Experiment: purple looks for the tray walls, driven by the pointer. The
 * pointer drops disturbances into the board as it moves (a click drops a big
 * one); each is a world position, a start time and a strength in `uDrops`, so
 * they stay put when the board pans. Each style is a GLSL body that sets `col`
 * from `world` (board units), `screen` (CSS px), `z` (zoom), `t` (seconds),
 * `ptr` (screen offset from the pointer), `near` (0..1 pointer falloff) and the
 * helper `liquid` (the tempo/reach-driven disturbance). Styles with `sim` run
 * a real simulation instead (fluidField.ts).
 * The switcher's sliders set uTempo (0 ink .. 1 mercury), uReach (0 one card ..
 * 1 two cards) and uAmbient (0 still .. 1 breathing).
 */

export const DROPS = 32;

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
uniform float uTempo;
uniform float uReach;
uniform float uAmbient;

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

// The liquid. Each drop sends out a bright front; behind it, ink spreads from
// the source and lingers, mercury wobbles and springs back. Tempo blends the two;
// reach is how far a front gets before it dies (one to two cards).
float liquid(vec2 w, float t) {
  float speed = mix(120.0, 300.0, uTempo);
  float life = mix(3.6, 1.7, uTempo);
  float reach = mix(230.0, 460.0, uReach);
  float sigma = mix(46.0, 22.0, uTempo);
  float k = mix(0.035, 0.085, uTempo);
  float spring = mix(0.15, 0.75, uTempo);
  float h = 0.0;
  for (int i = 0; i < ${DROPS}; i++) {
    vec4 d = uDrops[i];
    float age = t - d.z;
    if (d.w <= 0.0 || age < 0.0 || age > life) continue;
    float r = length(w - d.xy);
    if (r > reach) continue;
    float x = r - age * speed;
    float front = exp(-x * x / (2.0 * sigma * sigma));
    float behind = x < 0.0 ? cos(x * k) * exp(x / mix(50.0, 150.0, uTempo)) * spring : 0.0;
    float spread = age * speed * 0.45 + 30.0;
    float ink = exp(-r * r / (2.0 * spread * spread)) * (1.0 - uTempo) * 0.6;
    float fade = (1.0 - age / life);
    fade *= fade;
    float edge = 1.0 - smoothstep(reach * 0.55, reach, r);
    h += (front + behind + ink) * fade * edge * d.w;
  }
  // Overlapping drops saturate instead of piling up: 0..1, like a fluid level.
  return 1.0 - exp(-max(h, 0.0) * 0.85);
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
  // Still, or barely breathing: a slow faint swell, scaled by uAmbient.
  float breath = (fbm(world * 0.0015 + vec2(t * 0.012, -t * 0.008)) - 0.5) * uAmbient;
  vec3 col = mix(deep, plum, clamp(0.25 + breath * 1.4, 0.0, 1.0));
`;

export const POSTLUDE = `
  gl_FragColor = vec4(col, 1.0);
}
`;

export type FieldStyle = { id: string; name: string; note: string; body: string; sim?: 'ink' | 'goo' | 'surface' };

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
  float br = 0.78 + 0.22 * sin(t * 0.85 + q.x * 0.7 + q.y);
  float tone = clamp(0.35 + 0.65 * wy, 0.0, 1.0);
  col = mix(wall, vec3(0.30, 0.17, 0.46), tone);
  col = mix(col, violet, clamp(veins, 0.0, 1.0) * br);
`,
  },
  {
    id: 'channels',
    name: 'Channels',
    note: 'The seams are channels: purple liquid light floods along them from the pointer and drains back. Dimmed cards are windows onto it.',
    body: `
  float h = liquid(world, t);
  col = mix(col, violet, h * 0.85);
  col = mix(col, lilac, smoothstep(0.7, 1.0, h) * 0.45);
  col += violet * near * 0.05;
`,
  },
  {
    id: 'ink',
    name: 'Ink',
    sim: 'ink',
    note: 'A real fluid sim: the pointer stirs purple dye into the board; it swirls, curls and slowly fades. Click for a burst.',
    body: '',
  },
  {
    id: 'goo',
    name: 'Goo',
    sim: 'goo',
    note: 'The ink, made thick: glossy purple goo the pointer drags out; blobs ooze, merge and shrink back into droplets. Click for a splat.',
    body: '',
  },
  {
    id: 'surface',
    name: 'Surface',
    sim: 'surface',
    note: 'A simulated water surface: the pointer drags a wake, waves spread, bounce and interfere, and the light catches them. Click to drop a stone.',
    body: '',
  },
];

export const DEFAULT_STYLE = 'goo';

export type FieldParams = { tempo: number; reach: number; ambient: number };
export const DEFAULT_PARAMS: FieldParams = { tempo: 0.5, reach: 0.5, ambient: 0.4 };

export function styleSource(id: string) {
  const style = FIELD_STYLES.find((s) => s.id === id) ?? FIELD_STYLES[0];
  return PRELUDE + style.body + POSTLUDE;
}
