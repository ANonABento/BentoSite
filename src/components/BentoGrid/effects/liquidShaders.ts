/**
 * The liquid tray's display pass: the cards float on a lit liquid.
 *
 * - The liquid is the violet current (BoardField's pattern, in board space so it rides with the camera), its
 *   lookup pushed around by the fluid sim's velocity, so the pointer really stirs it and a fling sloshes it.
 * - It has a surface: a height from the current, normals from its screen-space derivatives, and a light that
 *   follows the pointer, so the ripples glint where you are.
 * - The cards are rounded boxes standing a little above it (their rects come in a float texture): each casts a
 *   soft shadow away from the light, the liquid brightens in a thin meniscus where it meets a card's edge, and
 *   picks up that card's category hue near it. The hovered card is lifted, so its shadow spreads.
 * - Ink from the sim (category hues splashed in on hover and click) is soft-clipped on top.
 * - `uBlue` crossfades to a blueprint: navy, a board-space grid, the current as contour lines, cards outlined.
 * - `uReveal` floods the liquid in from the middle of the screen during the boot.
 */

const HEADER = `#version 300 es
precision highp float;
precision highp sampler2D;
`;

export const MAX_CARDS = 160;

/**
 * The cards' field, drawn at a quarter of the resolution (it's soft, and a distance field interpolates
 * almost exactly), so the per-card loop runs on a sixteenth of the pixels. Two outputs:
 * 0 = (distance to the nearest card in CSS px, shadow 0..1, that card's lift, hue weight), 1 = (summed hue).
 */
export const CARD_FIELD = `${HEADER}
in vec2 vUv;
layout(location = 0) out vec4 field0;
layout(location = 1) out vec4 field1;

uniform sampler2D uCards;     // MAX_CARDS x 2, RGBA32F: row 0 rect (x, y, w, h) in board px; row 1 (r, g, b, lift)
uniform int uCount;
uniform vec2 uCss;
uniform vec2 uCam;
uniform float uZoom;
uniform vec3 uLight;
uniform float uRadius;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
  vec2 sp = vec2(vUv.x, 1.0 - vUv.y) * uCss;
  float zoom = max(uZoom, 0.001);
  vec2 world = (sp - uCss * 0.5) / zoom - uCam;
  float lit = uLight.z;
  vec2 lightPos = mix(uCss * vec2(0.2, -0.3), uLight.xy, lit);
  float lightH = mix(900.0, 360.0, lit);

  vec2 lightWorld = (lightPos - uCss * 0.5) / zoom - uCam;
  float dMin = 1e5;
  float shade = 1.0;
  vec3 hue = vec3(0.0);
  float hueW = 0.0;
  float lift = 0.0;
  for (int i = 0; i < ${MAX_CARDS}; i++) {
    if (i >= uCount) break;
    vec4 r = texelFetch(uCards, ivec2(i, 0), 0);
    vec4 a = texelFetch(uCards, ivec2(i, 1), 0);
    vec2 half_ = r.zw * 0.5;
    vec2 c = r.xy + half_;
    float rad = min(uRadius, min(half_.x, half_.y));
    float d = sdRoundBox(world - c, half_, rad) * zoom;
    if (d < dMin) {
      dMin = d;
      lift = a.w;
    }
    // Category hue bleeding into the liquid near each card, more for the lifted one.
    float w = exp(-max(d, 0.0) / ((22.0 + a.w * 30.0) * zoom)) * (0.35 + a.w);
    hue += a.rgb * w;
    hueW += w;
    // The shadow: where the ray from here to the light passes through the card, standing hc px proud.
    // Heights and blurs are board px, so the look holds at any zoom (zoomed out, the channels are thin).
    float hc = (10.0 + a.w * 46.0) * zoom;
    vec2 toward = (lightWorld - world) * (hc / lightH);
    float ds = sdRoundBox(world + toward - c, half_, rad) * zoom;
    float blur = 5.0 + hc * 0.55;
    shade = min(shade, mix(0.38 - a.w * 0.08, 1.0, smoothstep(-blur, blur, ds)));
  }

  // Half floats: keep the far distance in range.
  field0 = vec4(min(dMin, 2000.0), shade, lift, hueW);
  field1 = vec4(hue, 1.0);
}`;

export const LIQUID = `${HEADER}
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uVelocity;
uniform sampler2D uDye;
uniform sampler2D uField0;    // CARD_FIELD's outputs: (distance to nearest card in CSS px, shadow, lift, hue weight)
uniform sampler2D uField1;    // (summed hue)
uniform vec2 uCss;            // viewport, CSS px
uniform vec2 uCam;
uniform float uZoom;
uniform float uTime;
uniform vec3 uLight;          // pointer in CSS px (y down), and how present it is (0..1)
uniform float uMotion;        // 0..1, how fast the board is moving
uniform vec2 uVel;            // board velocity, CSS px/s
uniform float uBlue;          // blueprint mix
uniform float uReveal;        // boot flood, 0..1
uniform float uDensity;       // backing px per CSS px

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

float thread(float x) {
  return x > 0.0 ? x * x : 0.0;
}

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
  // CSS px, y down, like the DOM; then board space.
  vec2 sp = vec2(vUv.x, 1.0 - vUv.y) * uCss;
  float zoom = max(uZoom, 0.001);
  vec2 world = (sp - uCss * 0.5) / zoom - uCam;

  // ---- the liquid: the violet current, stirred by the sim
  vec2 vel = texture(uVelocity, vUv).xy;
  float t = uTime;
  vec2 p = world * 0.0042;
  p += uVel / zoom * 0.00035;
  // The sim's velocity bends the lookup: the pointer's wake drags the threads with it.
  p -= vec2(vel.x, -vel.y) * 0.0016;

  vec2 drift = vec2(t * 0.055, t * 0.038);
  float wx = fbm(p * 0.72 + drift);
  float wy = fbm(p * 0.72 - drift.yx + vec2(4.2, 1.3));
  vec2 q = p + (vec2(wx, wy) - 0.5) * (1.7 + uMotion * 0.8);
  float s1 = sin(dot(q, vec2(5.2, 1.15)) - t * 0.62);
  float s2 = sin(dot(q, vec2(-1.25, 4.6)) + t * 0.48);
  float s3 = sin(dot(q, vec2(3.1, -3.4)) + t * 0.33 + (wx - 0.5) * 2.4);
  float veins = thread(s1) * 0.72 + thread(s2) * 0.62 + thread(s3) * 0.5;
  float breath = 0.78 + 0.22 * sin(t * 0.85 + q.x * 0.7 + q.y);

  vec3 wall = vec3(0.105, 0.088, 0.085);
  vec3 quiet = vec3(0.24, 0.13, 0.38);
  vec3 seam = vec3(0.62, 0.45, 0.98);
  float tone = clamp(0.35 + 0.65 * wy, 0.0, 1.0);
  vec3 col = mix(wall, quiet, tone * 0.85);
  col = mix(col, seam, clamp(veins, 0.0, 1.0) * breath * 0.9);

  // ---- its surface, lit from the pointer
  float h = veins * 0.55 + tone * 0.45 + length(vel) * 0.004;
  vec2 grad = vec2(dFdx(h), -dFdy(h)) * uDensity;
  vec3 n = normalize(vec3(-grad * 26.0, 1.0));
  float lit = uLight.z;
  // Away from the pointer the light hangs up and to the left, so the walls are never flat.
  vec2 lightPos = mix(uCss * vec2(0.2, -0.3), uLight.xy, lit);
  float lightH = mix(900.0, 360.0, lit);
  vec3 L = normalize(vec3(lightPos - sp, lightH));
  vec3 Hv = normalize(L + vec3(0.0, 0.0, 1.0));
  float near = exp(-dot(lightPos - sp, lightPos - sp) / (420.0 * 420.0));
  float diffuse = clamp(dot(n, L), 0.0, 1.0);
  float spec = pow(max(dot(n, Hv), 0.0), 70.0);
  col *= 0.72 + 0.4 * diffuse;
  col += spec * (0.1 + 0.65 * near * lit) * vec3(1.0, 0.93, 0.86);
  col += near * lit * vec3(0.06, 0.045, 0.07);

  // ---- the cards standing in it: distance, shadow, lift and hue, from the quarter-res card field
  vec4 f0 = texture(uField0, vUv);
  vec4 f1 = texture(uField1, vUv);
  float dMin = f0.x;
  float shade = f0.y;
  float lift = f0.z;
  float hueW = f0.w;
  vec3 hue = f1.rgb;

  float gap = max(dMin, 0.0);
  // Derivatives only in uniform control flow: the card edge's normal, for the meniscus below.
  vec2 edgeN = normalize(vec2(dFdx(dMin), -dFdy(dMin)) + 1e-5);
  col *= shade;
  // Ambient occlusion into the corners of the seams.
  col *= 1.0 - 0.35 * exp(-gap / (9.0 * zoom));
  if (hueW > 0.0) {
    vec3 cat = hue / hueW;
    float glow = clamp(hueW, 0.0, 1.2);
    col += cat * glow * (0.05 + 0.22 * lift) * exp(-gap / (26.0 * zoom));
    // The meniscus: a thin bright line where the liquid climbs the card's wall, catching the light.
    float facing = clamp(dot(edgeN, normalize(sp - lightPos)) * -1.0, 0.0, 1.0);
    float rim = exp(-gap / 1.6) * smoothstep(-1.5, 0.5, dMin);
    col += rim * mix(cat, vec3(1.0, 0.95, 0.9), 0.35) * (0.1 + 0.55 * facing * (0.25 + near * lit) + 0.3 * lift);
  }

  // ---- ink from the sim
  vec3 dye = max(texture(uDye, vUv).rgb, 0.0);
  float peak = max(dye.r, max(dye.g, dye.b));
  if (peak > 0.0001) col += dye / peak * (1.0 - exp(-peak * 2.5)) * 0.55;

  // ---- blueprint
  if (uBlue > 0.001) {
    vec3 navy = vec3(0.04, 0.12, 0.25);
    vec2 g = abs(fract(world / 40.0 + 0.5) - 0.5) * 40.0 * zoom;
    vec2 G = abs(fract(world / 200.0 + 0.5) - 0.5) * 200.0 * zoom;
    float grid = (1.0 - smoothstep(0.0, 1.0, min(g.x, g.y))) * 0.18 + (1.0 - smoothstep(0.0, 1.2, min(G.x, G.y))) * 0.35;
    float contour = 1.0 - smoothstep(0.0, 0.06, abs(fract(h * 7.0) - 0.5) * 2.0 - 0.0);
    contour *= 0.12 + 0.3 * veins;
    float outline = 1.0 - smoothstep(0.0, 1.4, abs(dMin - 3.0));
    vec3 bp = navy + vec3(0.55, 0.8, 1.0) * (grid + contour + outline * 0.9) + spec * near * lit * vec3(0.4, 0.7, 1.0);
    col = mix(col, bp, uBlue);
  }

  // ---- the boot: the liquid floods out from the middle
  float reach = length(uCss) * 0.62;
  float front = uReveal * reach * 1.15;
  float fromMid = length(sp - uCss * 0.5);
  float flood = smoothstep(front, front - 140.0, fromMid);
  col = mix(vec3(0.05, 0.043, 0.04), col, flood);
  col += vec3(0.62, 0.45, 0.98) * 0.5 * exp(-abs(fromMid - front) / 18.0) * (1.0 - uReveal) * step(0.001, uReveal);

  float grain = fract(sin(dot(gl_FragCoord.xy + fract(t) * 97.0, vec2(12.9898, 78.233))) * 43758.5453);
  col += (grain - 0.5) * (3.0 / 255.0);
  fragColor = vec4(col, 1.0);
}`;
