/**
 * WGSL versions of the GLSL pipelines (`glsl.ts`); keep the two in step. Differences: textures
 * are stored top row first, so the blit samples without a flip; stamps are read from a storage
 * buffer; samples happen before any branch on varying values (WGSL uniformity rules).
 * Bindings: group 0 = uniforms, group 1 = texture i at 2i and its sampler at 2i + 1, group 2 = stamps.
 */
import { TILE } from "../../doc/textures";
import { LAYOUTS } from "./layout";
import type { PipelineId } from "./types";

function textures(id: PipelineId): string {
  return LAYOUTS[id].samplers.map((n, i) => `@group(1) @binding(${2 * i}) var ${n}: texture_2d<f32>;\n@group(1) @binding(${2 * i + 1}) var ${n}S: sampler;\n`).join("");
}

const NDC = `fn ndc(p: vec2f, size: vec2f) -> vec4f { return vec4f(p.x / size.x * 2.0 - 1.0, 1.0 - p.y / size.y * 2.0, 0.0, 1.0); }\n`;

const INK_COMMON = `
fn hash(p0: vec2f) -> f32 {
  var p = fract(p0 * vec2f(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  var f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2f(1.0, 0.0)), f.x), mix(hash(i + vec2f(0.0, 1.0)), hash(i + 1.0), f.x), f.y);
}
// Moving grain is fixed to the paper (world); stamped grain is fixed to the tip.
fn grain(world: vec2f, tip: vec2f) -> f32 {
  let q = select(world, tip, u.uGrain.z > 0.5) * u.uGrain.y;
  let t = textureSample(uGrainTex, uGrainTexS, q / 32.0).r;
  if (u.uGrain.x <= 0.0) { return 1.0; }
  let g = select(vnoise(q * 0.8) * 0.6 + vnoise(q * 2.3) * 0.4, t, u.uGrain.w > 0.5);
  return 1.0 - u.uGrain.x * (1.0 - smoothstep(0.15, 0.75, g));
}
fn hueShift(c: vec3f, turns: f32) -> vec3f {
  if (turns == 0.0) { return c; }
  let yiq = mat3x3f(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312) * c;
  let a = turns * 6.2831853;
  let ca = cos(a);
  let sa = sin(a);
  let r = vec3f(yiq.x, mat2x2f(ca, sa, -sa, ca) * yiq.yz);
  return clamp(mat3x3f(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703) * r, vec3f(0.0), vec3f(1.0));
}
fn clipped(w: vec2f) -> bool { return any(w < u.uClip.xy) || any(w > u.uClip.zw); }
fn ink(cov: f32, hue: f32) -> vec4f { return vec4f(hueShift(u.uColor, hue) * cov, cov); }
`;

const INK_VS_COMMON = `
@group(2) @binding(0) var<storage, read> st: array<f32>;
fn dev(w: vec2f) -> vec2f { return (u.uView * vec3f((u.uXf * vec3f(w, 1.0)).xy + u.uOff, 1.0)).xy; }
// Keep hairlines visible: fade instead of vanish.
fn hair(r: f32, a: f32) -> vec2f { return select(vec2f(r, a), vec2f(0.6, a * r / 0.6), r < 0.6); }
fn node(at: u32) -> array<vec4f, 2> {
  return array<vec4f, 2>(vec4f(st[at], st[at + 1u], st[at + 2u], st[at + 3u]), vec4f(st[at + 4u], st[at + 5u], 0.0, 0.0));
}
`;

const STAMP = `${LAYOUTS.stamp.wgsl()}${textures("stamp")}${NDC}${INK_COMMON}${INK_VS_COMMON}
struct VO {
  @builtin(position) pos: vec4f,
  @location(0) local: vec2f,
  @location(1) world: vec2f,
  @location(2) r: f32,
  @location(3) a: f32,
  @location(4) hue: f32,
  @location(5) ang: f32,
};
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO {
  let n = node(ii * u32(u.uStep));
  let s = n[0];
  let corner = vec2f(f32(vi & 1u), f32(vi >> 1u)) * 2.0 - 1.0;
  let ra = hair(s.z * u.uScale * u.uXs, s.w);
  let c = dev(s.xy);
  let p = c + corner * (ra.x + 1.0);
  var o: VO;
  o.local = p - c;
  o.world = (u.uInv * vec3f(p, 1.0)).xy;
  o.r = ra.x;
  o.a = ra.y;
  o.hue = n[1].y;
  let dir = (u.uView * u.uXf * vec3f(cos(n[1].x), sin(n[1].x), 0.0)).xy; // world angle -> screen, whatever the view
  o.ang = atan2(dir.y, dir.x);
  o.pos = ndc(p, u.uSize);
  return o;
}
@fragment fn fs(v: VO) -> @location(0) vec4f {
  let c = cos(v.ang);
  let s = sin(v.ang);
  let l = mat2x2f(c, -s, s, c) * v.local; // into the tip's frame
  let uv = l / (2.0 * v.r) + 0.5;
  let tipped = textureSample(uTipTex, uTipTexS, uv).a;
  var cov: f32;
  if (u.uTip.z > 0.5) {
    cov = select(tipped, 0.0, any(uv < vec2f(0.0)) || any(uv > vec2f(1.0)));
  } else {
    let d = length(vec2f(l.x, l.y / u.uTip.y));
    cov = select(1.0 - smoothstep(v.r * u.uTip.x - 0.5, v.r + 0.5, d), clamp(v.r - d + 0.5, 0.0, 1.0), u.uTip.x >= 0.95);
  }
  let o = ink(cov * v.a * grain(v.world, l / u.uScale), v.hue);
  if (clipped(v.world)) { discard; }
  return o;
}
`;

const CAPSULE = `${LAYOUTS.capsule.wgsl()}${textures("capsule")}${NDC}${INK_COMMON}${INK_VS_COMMON}
struct VO {
  @builtin(position) pos: vec4f,
  @location(0) p: vec2f,
  @location(1) world: vec2f,
  @location(2) @interpolate(flat) ends: vec4f,
  @location(3) @interpolate(flat) ra: vec4f,
  @location(4) @interpolate(flat) hue: vec2f,
};
@vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> VO {
  let at = ii * u32(u.uStep);
  let A = node(at);
  let B = node(at + u32(u.uNext));
  let a = hair(A[0].z * u.uScale * u.uXs, A[0].w);
  let b = hair(B[0].z * u.uScale * u.uXs, B[0].w);
  let ca = dev(A[0].xy);
  let cb = dev(B[0].xy);
  let lo = min(ca - a.x, cb - b.x) - 1.0;
  let hi = max(ca + a.x, cb + b.x) + 1.0;
  var o: VO;
  o.p = mix(lo, hi, vec2f(f32(vi & 1u), f32(vi >> 1u)));
  o.world = (u.uInv * vec3f(o.p, 1.0)).xy;
  o.ends = vec4f(ca, cb);
  o.ra = vec4f(a.x, b.x, a.y, b.y);
  o.hue = vec2f(A[1].y, B[1].y);
  o.pos = ndc(o.p, u.uSize);
  return o;
}
@fragment fn fs(v: VO) -> @location(0) vec4f {
  let ab = v.ends.zw - v.ends.xy;
  let l2 = dot(ab, ab);
  let t = select(0.0, clamp(dot(v.p - v.ends.xy, ab) / l2, 0.0, 1.0), l2 > 0.0);
  let d = length(v.p - (v.ends.xy + ab * t));
  let cov = clamp(mix(v.ra.x, v.ra.y, t) - d + 0.5, 0.0, 1.0) * mix(v.ra.z, v.ra.w, t);
  let o = ink(cov * grain(v.world, v.world), mix(v.hue.x, v.hue.y, t));
  if (clipped(v.world)) { discard; }
  return o;
}
`;

const FULL_VS = `
@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  return vec4f(select(-1.0, 3.0, vi == 1u), select(-1.0, 3.0, vi == 2u), 0.0, 1.0);
}
`;

const COMPOSITE = `${LAYOUTS.composite.wgsl()}${textures("composite")}${FULL_VS}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  return textureLoad(uCov, vec2i(pos.xy), 0) * u.uOpacity; // premultiplied; blend state picks normal vs multiply
}
`;

const FILL = `${LAYOUTS.fill.wgsl()}${FULL_VS}
@fragment fn fs() -> @location(0) vec4f { return u.uColor; }
`;

const BLIT = `${LAYOUTS.blit.wgsl()}${textures("blit")}${FULL_VS}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let q = (u.uM * vec3f(pos.xy, 1.0)).xy;
  let c = textureSample(uTex, uTexS, q / u.uSize);
  return select(c, u.uOutside, any(q < vec2f(0.0)) || any(q > u.uSize));
}
`;

const CORNER = `fn corner(a: vec4f, b: vec4f, i: u32) -> vec2f {
  return select(select(b.zw, b.xy, i == 2u), select(a.zw, a.xy, i == 0u), i < 2u);
}
`;

const MARK = `${LAYOUTS.mark.wgsl()}${NDC}${CORNER}
@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  return ndc((u.uView * vec3f(corner(u.uQ01, u.uQ23, vi), 1.0)).xy, u.uSize);
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(mix(vec3f(1.0), u.uColor.rgb, u.uColor.a), 1.0); }
`;

const QUAD = `${LAYOUTS.quad.wgsl()}${textures("quad")}${NDC}${CORNER}
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) world: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var o: VO;
  o.world = corner(u.uQ01, u.uQ23, vi);
  o.uv = corner(u.uUv01, u.uUv23, vi);
  o.pos = ndc((u.uView * vec3f(o.world, 1.0)).xy, u.uSize);
  return o;
}
@fragment fn fs(v: VO) -> @location(0) vec4f {
  let c = textureSample(uTex, uTexS, v.uv);
  if (v.world.x < u.uClip.x || v.world.y < u.uClip.y || v.world.x > u.uClip.z || v.world.y > u.uClip.w) { discard; }
  return vec4f(c.rgb * c.a, c.a) * u.uOpacity;
}
`;

const PAGE = `${LAYOUTS.page.wgsl()}${textures("page")}${NDC}
struct VO { @builtin(position) pos: vec4f, @location(0) world: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VO {
  let c = vec2f(f32(vi & 1u), f32(vi >> 1u));
  let p = select(c * u.uSize, (u.uView * vec3f(u.uRect.xy + c * u.uRect.zw, 1.0)).xy, u.uRect.z > 0.0);
  var o: VO;
  o.world = (u.uInv * vec3f(p, 1.0)).xy;
  o.pos = ndc(p, u.uSize);
  return o;
}
fn line(d: f32, w: f32) -> f32 { return clamp(w * u.uPx * 0.5 + 0.5 - abs(d) * u.uScale, 0.0, 1.0); }
fn near(v: f32, every: f32) -> f32 { return v - every * floor(v / every + 0.5); }
fn gmod(a: f32, b: f32) -> f32 { return a - b * floor(a / b); }
// Hide rulings once they get denser than a few px, instead of letting them turn to grey mush.
fn fade(every: f32) -> f32 { return smoothstep(3.0, 8.0, every * u.uScale / u.uPx); }
@fragment fn fs(v: VO) -> @location(0) vec4f {
  let paged = u.uRect.z > 0.0;
  let p = select(v.world, v.world - u.uRect.xy, paged);
  let tex = textureSample(uTex, uTexS, p / ${TILE}.0).rgb;
  let bg = textureSample(uBg, uBgS, clamp(p / u.uRect.zw, vec2f(0.0), vec2f(1.0)));
  let top = select(-1e9, 0.0, paged);
  var a = 0.0;
  if (u.uRule.x > 0.0 && p.y > top + u.uRule.y - u.uRule.x * 0.5) {
    a = max(a, line(near(p.y - u.uRule.y, u.uRule.x), 1.0) * fade(u.uRule.x));
  }
  if (u.uGrid > 0.0) {
    a = max(a, max(line(near(p.x, u.uGrid), 1.0), line(near(p.y, u.uGrid), 1.0)) * fade(u.uGrid));
  }
  if (u.uDots > 0.0) {
    let q = vec2f(near(p.x, u.uDots), near(p.y, u.uDots));
    a = max(a, clamp(1.4 * u.uPx + 0.5 - length(q) * u.uScale, 0.0, 1.0) * fade(u.uDots));
  }
  let body = !paged || u.uFooter <= 0.0 || p.y < u.uRect.w - u.uFooter;
  if (u.uMargin > 0.0 && body) { a = max(a, line(p.x - u.uMargin, 1.5)); }
  if (paged && u.uFooter > 0.0) { a = max(a, line(p.y - (u.uRect.w - u.uFooter), 1.5)); }
  if (u.uStaff.x > 0.0 && p.y > top + u.uStaff.z - u.uStaff.x) {
    let s = gmod(p.y - u.uStaff.z, u.uStaff.y);
    if (s < 4.5 * u.uStaff.x) { a = max(a, line(near(s, u.uStaff.x), 1.0) * fade(u.uStaff.x)); }
  }
  var base = select(u.uPaper, tex, u.uHasTex > 0.0);
  if (u.uHasBg > 0.0 && paged) { base = mix(u.uPaper, bg.rgb, bg.a); }
  return vec4f(mix(base, u.uInk, a * 0.6), 1.0);
}
`;

export const WGSL: Record<PipelineId, string> = {
  stamp: STAMP,
  capsule: CAPSULE,
  composite: COMPOSITE,
  fill: FILL,
  blit: BLIT,
  page: PAGE,
  mark: MARK,
  quad: QUAD,
};

/** Downsamples one mip level into the next (WebGPU has no generateMipmap). */
export const MIP = `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var s: sampler;
struct VO { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) vi: u32) -> VO {
  let p = vec2f(select(-1.0, 3.0, vi == 1u), select(-1.0, 3.0, vi == 2u));
  var o: VO;
  o.pos = vec4f(p, 0.0, 1.0);
  o.uv = vec2f(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  return o;
}
@fragment fn fs(v: VO) -> @location(0) vec4f { return textureSample(src, s, v.uv); }
`;
