/** GLSL ES 3.0 sources of the pipelines. Uniforms come from `layout.ts` as one std140 block each. */
import { TILE } from "../../doc/textures";
import { LAYOUTS } from "./layout";
import type { PipelineId } from "./types";

const V = "#version 300 es\n";
const P = "precision highp float;\n";

// Shared by the stamp and capsule passes: clip, grain, hue shift. Output is premultiplied RGBA coverage.
const INK_COMMON = `
uniform sampler2D uGrainTex;
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
}
// Moving grain is fixed to the paper (world); stamped grain is fixed to the tip.
float grain(vec2 world, vec2 tip) {
  if (uGrain.x <= 0.0) return 1.0;
  vec2 q = (uGrain.z > 0.5 ? tip : world) * uGrain.y;
  float g = uGrain.w > 0.5 ? texture(uGrainTex, q / 32.0).r : vnoise(q * 0.8) * 0.6 + vnoise(q * 2.3) * 0.4;
  return 1.0 - uGrain.x * (1.0 - smoothstep(0.15, 0.75, g));
}
vec3 hueShift(vec3 c, float turns) {
  if (turns == 0.0) return c;
  vec3 yiq = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312) * c;
  float a = turns * 6.2831853, ca = cos(a), sa = sin(a);
  yiq.yz = mat2(ca, sa, -sa, ca) * yiq.yz;
  return clamp(mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703) * yiq, 0.0, 1.0);
}
bool clipped(vec2 w) { return any(lessThan(w, uClip.xy)) || any(greaterThan(w, uClip.zw)); }
vec4 ink(float cov, float hue) { return vec4(hueShift(uColor, hue) * cov, cov); }
`;

const INK_VS_COMMON = `
vec2 dev(vec2 w) { return (uView * vec3((uXf * vec3(w, 1.0)).xy + uOff, 1.0)).xy; }
vec4 clip(vec2 p) { return vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0); }
// Keep hairlines visible: fade instead of vanish.
vec2 hair(float r, float a) { return r < 0.6 ? vec2(0.6, a * r / 0.6) : vec2(r, a); }
`;

const INK_U = LAYOUTS.stamp.glsl();

/** Textured or procedural dabs: one quad per stamp [x, y, r, a] + [angle, hue]. */
const STAMP_VS = `${V}${P}${INK_U}
layout(location = 0) in vec4 aStamp;
layout(location = 1) in vec2 aExtra;
${INK_VS_COMMON}
out vec2 vLocal;
out vec2 vWorld;
out float vR;
out float vA;
out float vHue;
out float vAng;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  vec2 ra = hair(aStamp.z * uScale * uXs, aStamp.w);
  vec2 c = dev(aStamp.xy);
  vec2 p = c + corner * (ra.x + 1.0);
  vLocal = p - c;
  vWorld = (uInv * vec3(p, 1.0)).xy;
  vR = ra.x;
  vA = ra.y;
  vHue = aExtra.y;
  vec2 dir = (uView * uXf * vec3(cos(aExtra.x), sin(aExtra.x), 0.0)).xy; // world angle -> screen, whatever the view
  vAng = atan(dir.y, dir.x);
  gl_Position = clip(p);
}`;

const STAMP_FS = `${V}${P}${INK_U}
in vec2 vLocal;
in vec2 vWorld;
in float vR;
in float vA;
in float vHue;
in float vAng;
uniform sampler2D uTipTex;
${INK_COMMON}
out vec4 o;
void main() {
  if (clipped(vWorld)) discard;
  float c = cos(vAng), s = sin(vAng);
  vec2 l = mat2(c, -s, s, c) * vLocal; // into the tip's frame
  float cov;
  if (uTip.z > 0.5) {
    vec2 uv = l / (2.0 * vR) + 0.5;
    cov = any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0))) ? 0.0 : texture(uTipTex, uv).a;
  } else {
    float d = length(vec2(l.x, l.y / uTip.y));
    cov = uTip.x >= 0.95 ? clamp(vR - d + 0.5, 0.0, 1.0) : 1.0 - smoothstep(vR * uTip.x - 0.5, vR + 0.5, d);
  }
  o = ink(cov * vA * grain(vWorld, l / uScale), vHue);
}`;

/** Ribbon brushes: one tapered capsule per pair of consecutive nodes (A = this node, B = the next). */
const CAPSULE_VS = `${V}${P}${INK_U}
layout(location = 0) in vec4 aA;
layout(location = 1) in vec2 aAx;
layout(location = 2) in vec4 aB;
layout(location = 3) in vec2 aBx;
${INK_VS_COMMON}
out vec2 vP;
out vec2 vWorld;
flat out vec4 vEnds;   // ca, cb (device px)
flat out vec4 vRA;     // ra, rb, aa, ab
flat out vec2 vHue;
void main() {
  vec2 a = hair(aA.z * uScale * uXs, aA.w), b = hair(aB.z * uScale * uXs, aB.w);
  vec2 ca = dev(aA.xy), cb = dev(aB.xy);
  vec2 lo = min(ca - a.x, cb - b.x) - 1.0, hi = max(ca + a.x, cb + b.x) + 1.0;
  vP = mix(lo, hi, vec2(gl_VertexID & 1, gl_VertexID >> 1));
  vWorld = (uInv * vec3(vP, 1.0)).xy;
  vEnds = vec4(ca, cb);
  vRA = vec4(a.x, b.x, a.y, b.y);
  vHue = vec2(aAx.y, aBx.y);
  gl_Position = clip(vP);
}`;

const CAPSULE_FS = `${V}${P}${INK_U}
in vec2 vP;
in vec2 vWorld;
flat in vec4 vEnds;
flat in vec4 vRA;
flat in vec2 vHue;
${INK_COMMON}
out vec4 o;
void main() {
  if (clipped(vWorld)) discard;
  vec2 ab = vEnds.zw - vEnds.xy;
  float l2 = dot(ab, ab);
  float t = l2 > 0.0 ? clamp(dot(vP - vEnds.xy, ab) / l2, 0.0, 1.0) : 0.0;
  float d = length(vP - (vEnds.xy + ab * t));
  float cov = clamp(mix(vRA.x, vRA.y, t) - d + 0.5, 0.0, 1.0) * mix(vRA.z, vRA.w, t);
  o = ink(cov * grain(vWorld, vWorld), mix(vHue.x, vHue.y, t));
}`;

const FULL_VS = `${V}
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const COMPOSITE_FS = `${V}${P}${LAYOUTS.composite.glsl()}
uniform sampler2D uCov;
out vec4 o;
void main() {
  o = texelFetch(uCov, ivec2(gl_FragCoord.xy), 0) * uOpacity; // premultiplied; blend func picks normal vs multiply
}`;

const FILL_FS = `${V}${P}${LAYOUTS.fill.glsl()}
out vec4 o;
void main() { o = uColor; }`;

const PAGE_U = LAYOUTS.page.glsl();

const PAGE_VS = `${V}${P}${PAGE_U}
out vec2 vWorld;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p = uRect.z > 0.0 ? (uView * vec3(uRect.xy + c * uRect.zw, 1.0)).xy : c * uSize;
  vWorld = (uInv * vec3(p, 1.0)).xy;
  gl_Position = vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0);
}`;

// Corners of a quad as two vec4s: top-left, top-right, bottom-left, bottom-right (strip order).
const CORNER = `vec2 corner(vec4 a, vec4 b, int i) { return i == 0 ? a.xy : i == 1 ? a.zw : i == 2 ? b.xy : b.zw; }`;

// A highlight quad: corners top-left, top-right, bottom-left, bottom-right (PDF QuadPoints order).
const MARK_VS = `${V}${P}${LAYOUTS.mark.glsl()}
${CORNER}
void main() {
  vec2 p = (uView * vec3(corner(uQ01, uQ23, gl_VertexID), 1.0)).xy;
  gl_Position = vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0);
}`;

const MARK_FS = `${V}${P}${LAYOUTS.mark.glsl()}
out vec4 o;
void main() { o = vec4(mix(vec3(1.0), uColor.rgb, uColor.a), 1.0); }`;

// Page objects: a textured world-space quad, clipped to its page. Pixels arrive straight; output premultiplied.
const QUAD_VS = `${V}${P}${LAYOUTS.quad.glsl()}
${CORNER}
out vec2 vUv;
out vec2 vWorld;
void main() {
  vWorld = corner(uQ01, uQ23, gl_VertexID);
  vUv = corner(uUv01, uUv23, gl_VertexID);
  vec2 p = (uView * vec3(vWorld, 1.0)).xy;
  gl_Position = vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0);
}`;

const QUAD_FS = `${V}${P}${LAYOUTS.quad.glsl()}
in vec2 vUv;
in vec2 vWorld;
uniform sampler2D uTex;
out vec4 o;
void main() {
  if (vWorld.x < uClip.x || vWorld.y < uClip.y || vWorld.x > uClip.z || vWorld.y > uClip.w) discard;
  vec4 c = texture(uTex, vUv);
  o = vec4(c.rgb * c.a, c.a) * uOpacity;
}`;

// Template ruling, all in page-local world units; see templates.ts for the features.
const PAGE_FS = `${V}${P}${PAGE_U}
in vec2 vWorld;
uniform sampler2D uBg;
uniform sampler2D uTex;  // paper texture tile, repeated every TILE world units
out vec4 o;
float line(float d, float w) { return clamp(w * uPx * 0.5 + 0.5 - abs(d) * uScale, 0.0, 1.0); }
float near(float v, float every) { return v - every * floor(v / every + 0.5); }
// Hide rulings once they get denser than a few px, instead of letting them turn to grey mush.
float fade(float every) { return smoothstep(3.0, 8.0, every * uScale / uPx); }
void main() {
  bool paged = uRect.z > 0.0;
  vec2 p = paged ? vWorld - uRect.xy : vWorld;
  float top = paged ? 0.0 : -1e9;
  float a = 0.0;
  if (uRule.x > 0.0 && p.y > top + uRule.y - uRule.x * 0.5)
    a = max(a, line(near(p.y - uRule.y, uRule.x), 1.0) * fade(uRule.x));
  if (uGrid > 0.0)
    a = max(a, max(line(near(p.x, uGrid), 1.0), line(near(p.y, uGrid), 1.0)) * fade(uGrid));
  if (uDots > 0.0) {
    vec2 q = vec2(near(p.x, uDots), near(p.y, uDots));
    a = max(a, clamp(1.4 * uPx + 0.5 - length(q) * uScale, 0.0, 1.0) * fade(uDots));
  }
  bool body = !paged || uFooter <= 0.0 || p.y < uRect.w - uFooter;
  if (uMargin > 0.0 && body) a = max(a, line(p.x - uMargin, 1.5));
  if (paged && uFooter > 0.0) a = max(a, line(p.y - (uRect.w - uFooter), 1.5));
  if (uStaff.x > 0.0 && p.y > top + uStaff.z - uStaff.x) {
    float s = mod(p.y - uStaff.z, uStaff.y);
    if (s < 4.5 * uStaff.x) a = max(a, line(near(s, uStaff.x), 1.0) * fade(uStaff.x));
  }
  vec3 base = uHasTex > 0.0 ? texture(uTex, p / ${TILE}.0).rgb : uPaper;
  if (uHasBg > 0.0 && paged) {
    vec4 t = texture(uBg, clamp(p / uRect.zw, 0.0, 1.0));
    base = mix(uPaper, t.rgb, t.a);
  }
  o = vec4(mix(base, uInk, a * 0.6), 1.0);
}`;

const BLIT_FS = `${V}${P}${LAYOUTS.blit.glsl()}
uniform sampler2D uTex;
out vec4 o;
void main() {
  vec2 q = (uM * vec3(gl_FragCoord.x, uH - gl_FragCoord.y, 1.0)).xy;
  if (any(lessThan(q, vec2(0.0))) || any(greaterThan(q, uSize))) { o = uOutside; return; }
  o = texture(uTex, vec2(q.x / uSize.x, 1.0 - q.y / uSize.y));
}`;

export const GLSL: Record<PipelineId, [string, string]> = {
  stamp: [STAMP_VS, STAMP_FS],
  capsule: [CAPSULE_VS, CAPSULE_FS],
  composite: [FULL_VS, COMPOSITE_FS],
  fill: [FULL_VS, FILL_FS],
  blit: [FULL_VS, BLIT_FS],
  page: [PAGE_VS, PAGE_FS],
  mark: [MARK_VS, MARK_FS],
  quad: [QUAD_VS, QUAD_FS],
};
