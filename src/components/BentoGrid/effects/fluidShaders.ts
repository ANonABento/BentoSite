/**
 * Shaders for the fluid walls: a stable-fluids solver (after Pavel
 * Dobryakov's WebGL-Fluid-Simulation, MIT) with two changes: advection takes
 * a `shift` so the field rides along with the board as it pans, and the
 * display pass draws the tray's lacquer, not a black void.
 */

const HEADER = `#version 300 es
precision highp float;
precision highp sampler2D;
`;

export const BASE_VERTEX = `${HEADER}
in vec2 aPosition;
out vec2 vUv;
out vec2 vL;
out vec2 vR;
out vec2 vT;
out vec2 vB;
uniform vec2 texelSize;
void main () {
  vUv = aPosition * 0.5 + 0.5;
  vL = vUv - vec2(texelSize.x, 0.0);
  vR = vUv + vec2(texelSize.x, 0.0);
  vT = vUv + vec2(0.0, texelSize.y);
  vB = vUv - vec2(0.0, texelSize.y);
  gl_Position = vec4(aPosition, 0.0, 1.0);
}`;

const FRAG = (body: string) => `${HEADER}
in vec2 vUv;
in vec2 vL;
in vec2 vR;
in vec2 vT;
in vec2 vB;
out vec4 fragColor;
${body}`;

export const SPLAT = FRAG(`
uniform sampler2D uTarget;
uniform float aspectRatio;
uniform vec3 color;
uniform vec2 point;
uniform float radius;
void main () {
  vec2 p = vUv - point;
  p.x *= aspectRatio;
  vec3 splat = exp(-dot(p, p) / radius) * color;
  fragColor = vec4(texture(uTarget, vUv).xyz + splat, 1.0);
}`);

/** Moves a field along the velocity, and by `shift` (uv) with the board. Outside the old frame is empty. */
export const ADVECTION = FRAG(`
uniform sampler2D uVelocity;
uniform sampler2D uSource;
uniform vec2 texelSize;
uniform vec2 shift;
uniform float dt;
uniform float dissipation;
void main () {
  vec2 p = vUv - shift;
  vec2 coord = p - dt * texture(uVelocity, p).xy * texelSize;
  if (coord.x < 0.0 || coord.x > 1.0 || coord.y < 0.0 || coord.y > 1.0) {
    fragColor = vec4(0.0);
    return;
  }
  fragColor = texture(uSource, coord) / (1.0 + dissipation * dt);
}`);

export const DIVERGENCE = FRAG(`
uniform sampler2D uVelocity;
void main () {
  float L = texture(uVelocity, vL).x;
  float R = texture(uVelocity, vR).x;
  float T = texture(uVelocity, vT).y;
  float B = texture(uVelocity, vB).y;
  vec2 C = texture(uVelocity, vUv).xy;
  if (vL.x < 0.0) { L = -C.x; }
  if (vR.x > 1.0) { R = -C.x; }
  if (vT.y > 1.0) { T = -C.y; }
  if (vB.y < 0.0) { B = -C.y; }
  fragColor = vec4(0.5 * (R - L + T - B), 0.0, 0.0, 1.0);
}`);

export const CURL = FRAG(`
uniform sampler2D uVelocity;
void main () {
  float L = texture(uVelocity, vL).y;
  float R = texture(uVelocity, vR).y;
  float T = texture(uVelocity, vT).x;
  float B = texture(uVelocity, vB).x;
  fragColor = vec4(0.5 * (R - L - T + B), 0.0, 0.0, 1.0);
}`);

export const VORTICITY = FRAG(`
uniform sampler2D uVelocity;
uniform sampler2D uCurl;
uniform float curl;
uniform float dt;
void main () {
  float L = texture(uCurl, vL).x;
  float R = texture(uCurl, vR).x;
  float T = texture(uCurl, vT).x;
  float B = texture(uCurl, vB).x;
  float C = texture(uCurl, vUv).x;
  vec2 force = 0.5 * vec2(abs(T) - abs(B), abs(R) - abs(L));
  force /= length(force) + 0.0001;
  force *= curl * C;
  force.y *= -1.0;
  vec2 velocity = texture(uVelocity, vUv).xy + force * dt;
  fragColor = vec4(clamp(velocity, -1000.0, 1000.0), 0.0, 1.0);
}`);

export const PRESSURE = FRAG(`
uniform sampler2D uPressure;
uniform sampler2D uDivergence;
void main () {
  float L = texture(uPressure, vL).x;
  float R = texture(uPressure, vR).x;
  float T = texture(uPressure, vT).x;
  float B = texture(uPressure, vB).x;
  float divergence = texture(uDivergence, vUv).x;
  fragColor = vec4((L + R + B + T - divergence) * 0.25, 0.0, 0.0, 1.0);
}`);

export const GRADIENT_SUBTRACT = FRAG(`
uniform sampler2D uPressure;
uniform sampler2D uVelocity;
void main () {
  float L = texture(uPressure, vL).x;
  float R = texture(uPressure, vR).x;
  float T = texture(uPressure, vT).x;
  float B = texture(uPressure, vB).x;
  vec2 velocity = texture(uVelocity, vUv).xy - vec2(R - L, T - B);
  fragColor = vec4(velocity, 0.0, 1.0);
}`);

export const CLEAR = FRAG(`
uniform sampler2D uTexture;
uniform float value;
void main () {
  fragColor = value * texture(uTexture, vUv);
}`);

/**
 * The walls: lacquer, the ink soft-clipped on top (so stacked splats glow
 * rather than blow out to white), a faint sheen where the cursor is, and a
 * little grain so the dark gradients don't band.
 */
export const DISPLAY = FRAG(`
uniform sampler2D uDye;
uniform vec3 base;
uniform vec2 lamp;
uniform float lampStrength;
uniform float aspectRatio;
uniform float time;
void main () {
  vec3 dye = max(texture(uDye, vUv).rgb, 0.0);
  // Soft-clip by the brightest channel so stacked ink keeps its hue instead of going cream,
  // and cap it: the walls glow, they never compete with the cards.
  float peak = max(dye.r, max(dye.g, dye.b));
  vec3 ink = peak > 0.0001 ? dye / peak * (1.0 - exp(-peak * 2.5)) * 0.5 : vec3(0.0);
  vec2 d = vUv - lamp;
  d.x *= aspectRatio;
  float sheen = exp(-dot(d, d) / 0.035) * lampStrength;
  vec3 color = base + ink + sheen * vec3(0.085, 0.066, 0.052);
  float grain = fract(sin(dot(gl_FragCoord.xy + fract(time) * 97.0, vec2(12.9898, 78.233))) * 43758.5453);
  color += (grain - 0.5) * (3.0 / 255.0);
  fragColor = vec4(color, 1.0);
}`);
