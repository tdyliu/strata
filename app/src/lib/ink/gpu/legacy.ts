import { lodStep } from "../lod";
import { Slicer } from "../slicer";
import { OVERVIEW_MAX, overviewSize } from "../overview";
import type { BrushDef } from "../../brush/def";
import { STAMP_STRIDE } from "../../brush/emitter";
import { assetBytes, imageFits, loadAsset, onAsset } from "../../brush/assets";
import { imageMax } from "../../brush/quality";
import { IDENTITY, screenBounds, viewMatrix, type View } from "../camera";
import type { Rect } from "../../doc/paper";
import type { ItemBackend, ObjectDraw } from "../../items/backend";
import { ruleColor, type Template } from "../../doc/templates";
import { blendFor, flipInk } from "../flip";
import { TILE, textureData, textureOf } from "../../doc/textures";

export interface DrawItem {
  stamps: Float32Array;
  count: number;
  bbox: Float32Array;
  color: string;
  def: BrushDef;
  /** Stamps are capsule nodes (see isRibbon). */
  ribbon: boolean;
  /** World position of the stroke's page origin; stamps are page-local. */
  off?: readonly [number, number];
  /** World rectangle the stroke is clipped to (its page). */
  clip?: Rect;
  /** Page-local affine (3×3, column-major) applied before `off`: a selection being moved, scaled or rotated. */
  xf?: Float32Array;
  /** Multiplies the brush's opacity. */
  opacity?: number;
  /** Widest stamp radius, world units; enables level of detail when set. */
  reach?: number;
  /** On a dark ("flipped") page: shown with flipped lightness, highlighters screen (ink/flip.ts). */
  flip?: boolean;
}

/** A run of items composited together: one layer of one page. */
export interface DrawGroup {
  opacity: number;
  /** The layer's page objects, drawn under its ink. */
  objects?: ObjectDraw[];
  items: Iterable<DrawItem>;
}

const IDENT3 = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

/** One page's background: paper colour and template ruling. */
export interface PageDraw {
  rect: Rect;
  color: string;
  template: Template;
  /** Infinite canvas: fill the screen, rule from the world origin, no margins. */
  unbounded: boolean;
  /** A PDF page or image under the ruling, already turned to the page's rotation. */
  bg?: ImageBitmap | null;
  /** Text highlights: world-space quads (8 numbers each), multiplied over the page. */
  marks?: { quads: number[]; color: string }[];
  /** Dark theme over "None" paper: draw the paper dark (see setDark). */
  flip?: boolean;
  /** Paper texture id (doc/textures.ts); its tile repeats across the page. */
  texture?: string;
}

/** Highlight opacity: strong enough to see, light enough to read through. */
const MARK_ALPHA = 0.35;

/** Around and between pages. */
/** Opacity gain for highlighters screened over dark pages (see blendFor). */
const SCREEN_BOOST = 1.8;
const DESK = [0xe3 / 255, 0xe7 / 255, 0xe4 / 255];
const NO_CLIP: Rect = { x: -1e7, y: -1e7, w: 2e7, h: 2e7 };

// Shared by the stamp and capsule passes: clip, grain, hue shift. Output is premultiplied RGBA coverage.
const INK_COMMON = `
uniform vec4 uClip;      // world x0, y0, x1, y1
uniform vec3 uColor;
uniform vec4 uGrain;     // strength, scale, stamped (0/1), has image (0/1)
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
uniform mat3 uView;    // world -> device px
uniform mat3 uInv;     // device px -> world
uniform vec2 uSize;    // device px
uniform float uScale;  // world -> device px length
uniform vec2 uOff;     // page origin, world
uniform mat3 uXf;      // page-local transform (a selection being moved)
uniform float uXs;     // its uniform scale, for radii
vec2 dev(vec2 w) { return (uView * vec3((uXf * vec3(w, 1.0)).xy + uOff, 1.0)).xy; }
vec4 clip(vec2 p) { return vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0); }
// Keep hairlines visible: fade instead of vanish.
vec2 hair(float r, float a) { return r < 0.6 ? vec2(0.6, a * r / 0.6) : vec2(r, a); }
`;

/** Textured or procedural dabs: one quad per stamp [x, y, r, a] + [angle, hue]. */
const STAMP_VS = `#version 300 es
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

const STAMP_FS = `#version 300 es
precision highp float;
in vec2 vLocal;
in vec2 vWorld;
in float vR;
in float vA;
in float vHue;
in float vAng;
uniform vec3 uTip;     // hardness, roundness, has image (0/1)
uniform sampler2D uTipTex;
uniform float uScale;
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
const CAPSULE_VS = `#version 300 es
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

const CAPSULE_FS = `#version 300 es
precision highp float;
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

const FULL_VS = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
uniform sampler2D uCov;
uniform float uOpacity;
out vec4 o;
void main() {
  o = texelFetch(uCov, ivec2(gl_FragCoord.xy), 0) * uOpacity; // premultiplied; blend func picks normal vs multiply
}`;

const PAGE_VS = `#version 300 es
uniform vec4 uRect;   // world x, y, w, h; w <= 0 covers the screen
uniform mat3 uView;
uniform mat3 uInv;
uniform vec2 uSize;
out vec2 vWorld;
void main() {
  vec2 c = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vec2 p = uRect.z > 0.0 ? (uView * vec3(uRect.xy + c * uRect.zw, 1.0)).xy : c * uSize;
  vWorld = (uInv * vec3(p, 1.0)).xy;
  gl_Position = vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0);
}`;

// A highlight quad: corners top-left, top-right, bottom-left, bottom-right (PDF QuadPoints order).
const MARK_VS = `#version 300 es
uniform vec2 uQ[4];
uniform mat3 uView;
uniform vec2 uSize;
void main() {
  vec2 p = (uView * vec3(uQ[gl_VertexID], 1.0)).xy;
  gl_Position = vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0);
}`;

// Page objects: a textured world-space quad, clipped to its page. Pixels arrive straight; output premultiplied.
const QUAD_VS = `#version 300 es
uniform vec2 uQ[4];
uniform vec2 uUv[4];
uniform mat3 uView;
uniform vec2 uSize;
out vec2 vUv;
out vec2 vWorld;
void main() {
  vWorld = uQ[gl_VertexID];
  vUv = uUv[gl_VertexID];
  vec2 p = (uView * vec3(vWorld, 1.0)).xy;
  gl_Position = vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0);
}`;

const QUAD_FS = `#version 300 es
precision mediump float;
in vec2 vUv;
in vec2 vWorld;
uniform sampler2D uTex;
uniform vec4 uClip;
uniform float uOpacity;
out vec4 o;
void main() {
  if (vWorld.x < uClip.x || vWorld.y < uClip.y || vWorld.x > uClip.z || vWorld.y > uClip.w) discard;
  vec4 c = texture(uTex, vUv);
  o = vec4(c.rgb * c.a, c.a) * uOpacity;
}`;

const MARK_FS = `#version 300 es
precision mediump float;
uniform vec4 uColor;
out vec4 o;
void main() { o = vec4(mix(vec3(1.0), uColor.rgb, uColor.a), 1.0); }`;

// Template ruling, all in page-local world units; see templates.ts for the features.
const PAGE_FS = `#version 300 es
precision highp float;
in vec2 vWorld;
uniform vec4 uRect;
uniform vec3 uPaper;
uniform vec3 uInk;
uniform float uScale;  // world -> device px
uniform float uPx;     // device px per CSS px
uniform vec2 uRule;    // every, top
uniform float uGrid;
uniform float uDots;
uniform float uMargin;
uniform float uFooter;
uniform vec3 uStaff;   // gap, every, top
uniform sampler2D uBg;
uniform float uHasBg;
uniform sampler2D uTex;  // paper texture tile, repeated every TEX_TILE world units
uniform float uHasTex;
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

const BLIT_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform mat3 uM;    // current device px -> layer device px (identity when the layer is fresh)
uniform vec2 uSize;  // source size, device px
uniform float uH;    // screen height, device px
uniform vec4 uOutside; // paper for the layer; transparent for a selection
out vec4 o;
void main() {
  vec2 q = (uM * vec3(gl_FragCoord.x, uH - gl_FragCoord.y, 1.0)).xy;
  if (any(lessThan(q, vec2(0.0))) || any(greaterThan(q, uSize))) { o = uOutside; return; }
  o = texture(uTex, vec2(q.x / uSize.x, 1.0 - q.y / uSize.y));
}`;

interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
}

interface Prog {
  p: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
}

export class Renderer implements ItemBackend {
  readonly gl: WebGL2RenderingContext;
  /** Thin the stamps of strokes a few pixels wide in committed ink (never live ink, selections or exports). */
  lod = false;
  /** Keep a rough overview picture (the "Rough preview while moving" setting); off frees its memory. */
  get overview(): boolean {
    return this.ovOn;
  }
  set overview(on: boolean) {
    this.ovOn = on;
    if (!on) this.dropOverview();
  }
  private ovOn = false;
  readonly desynchronized: boolean;
  private w = 1;
  private h = 1;
  private dpr = 1;
  private view: View = IDENTITY;
  private mat = viewMatrix(IDENTITY, 1);
  private inv = new Float32Array(9);
  /** World -> device px matrix the layer was last rebuilt with. */
  private layerMat = viewMatrix(IDENTITY, 1);
  private stamp!: Prog;
  private capsule!: Prog;
  private composite!: Prog;
  private blit!: Prog;
  private page!: Prog;
  /** Shown around the cached layer while it is resampled: desk, or paper on an infinite canvas. */
  private backdrop = DESK;
  private vao!: WebGLVertexArrayObject;
  private stream!: WebGLBuffer;
  private layer!: Target;
  private scratch!: Target;
  /** Translucent layers draw here before compositing; created on first use. */
  private group?: Target;
  /** A progressive rebuild draws here until it swaps with `layer`; created on first use. */
  private back?: Target;
  /** While a dirty rectangle is redrawn: the device-pixel box [x0, y0, x1, y1] every pass is held to. */
  private clip: [number, number, number, number] | null = null;
  /** Rough picture of the area around the view, shown where the layer has nothing yet (`overview`). */
  private ov?: { front: Target; back: Target; w: number; h: number; mat: Float32Array };
  private ovJob?: { slicer: Slicer<() => void>; view: View; mat: Float32Array };
  private job?: { view: View; mat: Float32Array; backdrop: number[]; slicer: Slicer<() => void> };
  /** A selection's picture, and the world to device matrix it was drawn with. */
  private sel?: Target;
  private selMat = viewMatrix(IDENTITY, 1);
  private cache = new WeakMap<Float32Array, { buf: WebGLBuffer; count: number }>();
  private colors = new Map<string, number[]>();
  private flipped = new Map<string, number[]>();
  /** Flipped pages' paper colour (the theme's paper) and the desk around pages. */
  private darkPaper = "#1B2022";
  private desk = DESK;
  /** Tip and grain PNGs by sha, kept so textures survive a context restore. */
  private textures = new Map<string, WebGLTexture | "loading" | "missing">();
  /** Called when an image tip or grain finishes loading, so the caller can rebuild the layer. */
  onAsset?: () => void;
  /** An image that was missing has arrived (a note opened, a pack imported): draw with it now. */
  private offAsset = onAsset((sha) => {
    if (this.textures.get(sha) !== "missing") return;
    this.textures.delete(sha);
    this.onAsset?.();
  });

  /** Stops listening for images; call when the renderer is discarded. */
  release() {
    this.offAsset();
  }

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      desynchronized: true,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.desynchronized = gl.getContextAttributes()?.desynchronized ?? false;
    this.init();
  }

  /** (Re)create all GPU resources; also called after context restore. */
  init() {
    const gl = this.gl;
    this.cache = new WeakMap();
    const ink = ["uView", "uInv", "uSize", "uScale", "uOff", "uXf", "uXs", "uClip", "uColor", "uGrain", "uGrainTex"];
    this.stamp = program(gl, STAMP_VS, STAMP_FS, [...ink, "uTip", "uTipTex"]);
    this.capsule = program(gl, CAPSULE_VS, CAPSULE_FS, ink);
    this.textures = new Map();
    this.page = program(gl, PAGE_VS, PAGE_FS, [
      "uRect", "uView", "uInv", "uSize", "uPaper", "uInk", "uScale", "uPx",
      "uRule", "uGrid", "uDots", "uMargin", "uFooter", "uStaff", "uBg", "uHasBg", "uTex", "uHasTex",
    ]);
    this.bgTex = new Map();
    this.mark = program(gl, MARK_VS, MARK_FS, ["uQ", "uView", "uSize", "uColor"]);
    this.quad = program(gl, QUAD_VS, QUAD_FS, ["uQ", "uUv", "uView", "uSize", "uTex", "uClip", "uOpacity"]);
    this.objTex = new Map();
    this.composite = program(gl, FULL_VS, COMPOSITE_FS, ["uCov", "uOpacity"]);
    this.blit = program(gl, FULL_VS, BLIT_FS, ["uTex", "uM", "uSize", "uH", "uOutside"]);
    this.vao = gl.createVertexArray()!;
    this.stream = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 1);
    }
    this.layer = target(gl, gl.RGBA8, this.w, this.h, gl.LINEAR);
    this.scratch = target(gl, gl.RGBA8, this.w, this.h);
    this.group = this.sel = this.back = undefined;
    this.job = undefined; // a context restore drops any rebuild in flight
    this.ov = undefined;
    this.ovJob = undefined;
  }

  get size() {
    return { w: this.w, h: this.h };
  }

  resize(cssW: number, cssH: number, dpr: number) {
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    const gl = this.gl;
    this.w = this.canvas.width = w;
    this.h = this.canvas.height = h;
    this.dpr = dpr;
    this.cancelRebuild();
    for (const t of [this.layer, this.scratch, this.group, this.sel, this.back]) {
      if (!t) continue;
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    this.group = this.sel = this.back = undefined;
    this.layer = target(gl, gl.RGBA8, w, h, gl.LINEAR);
    this.scratch = target(gl, gl.RGBA8, w, h);
    this.setView(this.view);
  }

  setView(v: View) {
    this.view = v;
    this.mat = viewMatrix(v, this.dpr);
    const k = v.scale * this.dpr;
    const ci = Math.cos(v.angle) / k;
    const si = Math.sin(v.angle) / k;
    const tx = this.mat[6];
    const ty = this.mat[7];
    this.inv.set([ci, -si, 0, si, ci, 0, -(ci * tx + si * ty), si * tx - ci * ty, 1]);
  }

  /**
   * Redraw the committed layer from scratch (view change, undo, erase). An opaque group draws
   * straight in; a translucent one (a layer below 100%) draws into the group target first, then
   * composites at its opacity, so its own strokes don't show through each other.
   */
  rebuild(pages: PageDraw[], groups: Iterable<DrawGroup>, top: ObjectDraw[] = []) {
    this.cancelRebuild();
    this.backdrop = this.backdropOf(pages);
    this.layerMat = this.mat.slice();
    for (const op of this.ops(pages, groups, top)) op();
  }

  /**
   * Start a full rebuild spread over frames: it draws into a back target while the current
   * layer stays on screen (resampled), and swaps in when `stepRebuild` finishes it.
   */
  beginRebuild(pages: PageDraw[], groups: Iterable<DrawGroup>, top: ObjectDraw[] = []) {
    this.cancelRebuild();
    const gl = this.gl;
    this.back ??= target(gl, gl.RGBA8, this.w, this.h, gl.LINEAR);
    this.job = { view: this.view, mat: this.mat.slice(), backdrop: this.backdropOf(pages), slicer: new Slicer(this.ops(pages, groups, top)) };
  }

  /** Runs the rebuild for about `budgetMs`; true once it is done and showing. */
  stepRebuild(budgetMs: number): boolean {
    const job = this.job;
    if (!job) return true;
    if (job.view !== this.view) {
      this.cancelRebuild(); // the view moved: the caller starts again once it rests
      return true;
    }
    [this.layer, this.back] = [this.back!, this.layer]; // ops draw into `layer`
    const done = job.slicer.step(budgetMs, (op) => op());
    [this.layer, this.back] = [this.back!, this.layer];
    if (!done) return false;
    [this.layer, this.back] = [this.back!, this.layer];
    this.layerMat = job.mat;
    this.backdrop = job.backdrop;
    this.job = undefined;
    return true;
  }

  /**
   * Redraw only a world rectangle of the layer (an erase, undo or remote edit touched it). The
   * layer must already be under the current view. A rebuild in flight is restarted in full instead.
   */
  redrawRect(world: Rect, pages: PageDraw[], groups: Iterable<DrawGroup>, top: ObjectDraw[] = []) {
    if (this.job) return this.beginRebuild(pages, groups, top);
    const [sx0, sy0, sx1, sy1] = screenBounds(this.view, [world.x, world.y, world.x + world.w, world.y + world.h]);
    const d = this.dpr;
    const box: [number, number, number, number] = [
      Math.max(0, Math.floor(sx0 * d) - 2),
      Math.max(0, Math.floor(sy0 * d) - 2),
      Math.min(this.w, Math.ceil(sx1 * d) + 2),
      Math.min(this.h, Math.ceil(sy1 * d) + 2),
    ];
    if (box[2] <= box[0] || box[3] <= box[1]) return;
    this.clip = box;
    try {
      for (const op of this.ops(pages, groups, top)) op();
    } finally {
      this.clip = null;
      this.gl.disable(this.gl.SCISSOR_TEST);
    }
  }

  /**
   * Start redrawing the overview of world rectangle `bounds` (level of detail forced), in slices
   * run by `stepOverview`; it swaps in when done, so a half-drawn overview never shows.
   */
  refreshOverview(bounds: Rect, pages: PageDraw[], groups: Iterable<DrawGroup>, top: ObjectDraw[] = []) {
    if (!this.ovOn) return;
    const gl = this.gl;
    const [w, h] = overviewSize(bounds, Math.min(OVERVIEW_MAX, this.w, this.h)); // the scratch target must cover it
    if (!this.ov || this.ov.w !== w || this.ov.h !== h) {
      this.dropOverview();
      this.ov = { front: target(gl, gl.RGBA8, w, h, gl.LINEAR), back: target(gl, gl.RGBA8, w, h, gl.LINEAR), w, h, mat: new Float32Array(9) };
      const g = this.gl;
      g.bindFramebuffer(g.FRAMEBUFFER, this.ov.front.fbo);
      g.clearColor(this.backdrop[0], this.backdrop[1], this.backdrop[2], 1);
      g.clear(g.COLOR_BUFFER_BIT);
    }
    const scale = w / bounds.w / this.dpr;
    const view: View = { x: -bounds.x * scale, y: -bounds.y * scale, scale, angle: 0 };
    this.ovJob = { view, mat: viewMatrix(view, this.dpr), slicer: new Slicer(this.ops(pages, groups, top)) };
  }

  /** Runs the overview redraw for about `budgetMs`; true when there is nothing left to do. */
  stepOverview(budgetMs: number): boolean {
    const job = this.ovJob, ov = this.ov;
    if (!job || !ov) return true;
    const saved = { layer: this.layer, w: this.w, h: this.h, view: this.view, lod: this.lod };
    this.layer = ov.back;
    this.w = ov.w;
    this.h = ov.h;
    this.lod = true;
    this.setView(job.view);
    let done: boolean;
    try {
      done = job.slicer.step(budgetMs, (op) => op());
    } finally {
      this.layer = saved.layer;
      this.w = saved.w;
      this.h = saved.h;
      this.lod = saved.lod;
      this.setView(saved.view);
    }
    if (!done) return false;
    [ov.front, ov.back] = [ov.back, ov.front];
    ov.mat = job.mat;
    this.ovJob = undefined;
    return true;
  }

  get overviewBusy(): boolean {
    return !!this.ovJob;
  }

  private dropOverview() {
    const gl = this.gl;
    for (const t of this.ov ? [this.ov.front, this.ov.back] : []) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    this.ov = undefined;
    this.ovJob = undefined;
  }

  /** Full-target passes: the whole target, or just the dirty box while one is redrawn. */
  private unclipped() {
    const gl = this.gl;
    const c = this.clip;
    if (!c) return gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(c[0], this.h - c[3], c[2] - c[0], c[3] - c[1]);
  }

  cancelRebuild() {
    this.job?.slicer.clear();
    this.job = undefined;
  }

  get rebuilding(): boolean {
    return !!this.job;
  }

  private backdropOf(pages: PageDraw[]): number[] {
    return pages[0]?.unbounded ? this.rgb(pages[0].flip ? this.darkPaper : pages[0].color) : this.desk;
  }

  /** The steps of a full rebuild, each drawing into whatever `layer` is when it runs. */
  private ops(pages: PageDraw[], groups: Iterable<DrawGroup>, top: ObjectDraw[]): (() => void)[] {
    const gl = this.gl;
    const backdrop = this.backdropOf(pages);
    const ops: (() => void)[] = [
      () => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.layer.fbo);
        gl.viewport(0, 0, this.w, this.h);
        this.unclipped();
        gl.disable(gl.BLEND);
        gl.clearColor(backdrop[0], backdrop[1], backdrop[2], 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.dropClosedBgs();
        for (const pg of pages) this.drawPage(pg);
      },
    ];
    for (const g of groups) {
      if (g.opacity <= 0) continue;
      if (g.opacity >= 1) {
        if (g.objects?.length) ops.push(() => this.drawObjects(this.layer, g.objects!));
        for (const it of g.items) ops.push(() => this.draw(this.layer, it, true));
        continue;
      }
      const items = [...g.items];
      if (!items.length && !g.objects?.length) continue;
      ops.push(() => {
        this.group ??= target(gl, gl.RGBA8, this.w, this.h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.group.fbo);
        this.unclipped();
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        if (g.objects?.length) this.drawObjects(this.group, g.objects);
      });
      for (const it of items) ops.push(() => this.draw(this.group!, it, true));
      ops.push(() => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.layer.fbo);
        gl.viewport(0, 0, this.w, this.h);
        this.unclipped();
        gl.enable(gl.BLEND);
        gl.blendEquation(gl.FUNC_ADD);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.bindVertexArray(null);
        gl.useProgram(this.composite.p);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.group!.tex);
        gl.uniform1i(this.composite.u.uCov, 0);
        gl.uniform1f(this.composite.u.uOpacity, g.opacity);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      });
    }
    if (top.length) ops.push(() => this.drawObjects(this.layer, top));
    return ops;
  }

  // ---- page objects (ItemBackend) ----------------------------------------

  private quad!: Prog;
  private objTex = new Map<string, WebGLTexture>();

  texture(key: string, src: TexImageSource) {
    const gl = this.gl;
    let tex = this.objTex.get(key);
    if (!tex) {
      tex = gl.createTexture()!;
      this.objTex.set(key, tex);
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  has(key: string): boolean {
    return this.objTex.has(key);
  }

  drop(key: string) {
    const tex = this.objTex.get(key);
    if (tex) this.gl.deleteTexture(tex);
    this.objTex.delete(key);
  }

  /** Draws into the layer target with the current view (used outside rebuild, e.g. by exports). */
  drawQuad(src: string | ImageBitmap, corners: number[], uv: [number, number, number, number], clip: Rect, opacity: number) {
    this.drawObjects(this.layer, [{ src, corners, uv, clip, opacity }]);
  }

  private drawObjects(dst: Target, objs: ObjectDraw[]) {
    const gl = this.gl;
    const u = this.quad.u;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, this.w, this.h);
    this.unclipped();
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindVertexArray(null);
    gl.useProgram(this.quad.p);
    gl.uniformMatrix3fv(u.uView, false, this.mat);
    gl.uniform2f(u.uSize, this.w, this.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(u.uTex, 0);
    for (const o of objs) {
      const tex = typeof o.src === "string" ? this.objTex.get(o.src) : o.src.width ? this.bgTexture(o.src) : undefined;
      if (!tex) continue;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      const c = o.corners;
      const [u0, v0, u1, v1] = o.uv;
      // Strip order: top-left, top-right, bottom-left, bottom-right.
      gl.uniform2fv(u.uQ, [c[0], c[1], c[2], c[3], c[6], c[7], c[4], c[5]]);
      gl.uniform2fv(u.uUv, [u0, v0, u1, v0, u0, v1, u1, v1]);
      gl.uniform4f(u.uClip, o.clip.x, o.clip.y, o.clip.x + o.clip.w, o.clip.y + o.clip.h);
      gl.uniform1f(u.uOpacity, o.opacity);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.BLEND);
  }

  private drawPage(pg: PageDraw) {
    const gl = this.gl;
    const u = this.page.u;
    const t = pg.template;
    gl.useProgram(this.page.p);
    gl.bindVertexArray(null);
    const r = pg.rect;
    gl.uniform4f(u.uRect, r.x, r.y, pg.unbounded ? 0 : r.w, r.h);
    gl.uniformMatrix3fv(u.uView, false, this.mat);
    gl.uniformMatrix3fv(u.uInv, false, this.inv);
    gl.uniform2f(u.uSize, this.w, this.h);
    const paper = pg.flip ? this.darkPaper : pg.color;
    gl.uniform3fv(u.uPaper, this.rgb(paper));
    gl.uniform3fv(u.uInk, this.rgb(ruleColor(paper)));
    gl.uniform1f(u.uScale, this.view.scale * this.dpr);
    gl.uniform1f(u.uPx, this.dpr);
    gl.uniform2f(u.uRule, t.rule?.every ?? 0, t.rule?.top ?? 0);
    gl.uniform1f(u.uGrid, t.grid ?? 0);
    gl.uniform1f(u.uDots, t.dots ?? 0);
    gl.uniform1f(u.uMargin, t.margin ?? 0);
    gl.uniform1f(u.uFooter, t.footer ?? 0);
    gl.uniform3f(u.uStaff, t.staff?.gap ?? 0, t.staff?.every ?? 1, t.staff?.top ?? 0);
    const bg = pg.bg && pg.bg.width ? this.bgTexture(pg.bg) : null;
    gl.uniform1f(u.uHasBg, bg ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, bg);
    gl.uniform1i(u.uBg, 0);
    const tex = pg.texture && !pg.flip ? this.paperTexture(pg.texture) : null;
    gl.uniform1f(u.uHasTex, tex ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(u.uTex, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (pg.marks?.length) this.drawMarks(pg.marks);
  }

  private mark!: Prog;

  /** Highlights multiply over the page (the layer is opaque here), so text stays dark. */
  private drawMarks(marks: { quads: number[]; color: string }[]) {
    const gl = this.gl;
    const u = this.mark.u;
    gl.useProgram(this.mark.p);
    gl.uniformMatrix3fv(u.uView, false, this.mat);
    gl.uniform2f(u.uSize, this.w, this.h);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.DST_COLOR, gl.ZERO);
    for (const m of marks) {
      const [r, g, b] = this.rgb(m.color);
      gl.uniform4f(u.uColor, r, g, b, MARK_ALPHA);
      for (let k = 0; k + 7 < m.quads.length; k += 8) {
        gl.uniform2fv(u.uQ, m.quads.slice(k, k + 8));
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }
    gl.disable(gl.BLEND);
  }

  /** Page background textures, one per bitmap; the bitmap cache owns (and closes) the bitmaps. */
  private bgTex = new Map<ImageBitmap, WebGLTexture>();

  private paperTex = new Map<string, WebGLTexture>();

  /** A paper texture's tile, uploaded once, repeating, mipmapped so it doesn't shimmer zoomed out. */
  private paperTexture(id: string): WebGLTexture | null {
    let t = this.paperTex.get(id);
    if (t) return t;
    if (!textureOf(id)) return null;
    const gl = this.gl;
    t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TILE, TILE, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(textureData(id).buffer));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.generateMipmap(gl.TEXTURE_2D);
    this.paperTex.set(id, t);
    return t;
  }

  private bgTexture(bmp: ImageBitmap): WebGLTexture {
    let tex = this.bgTex.get(bmp);
    if (tex) return tex;
    const gl = this.gl;
    tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.bgTex.set(bmp, tex);
    return tex;
  }

  /** A closed ImageBitmap reports a zero size: its texture goes too. */
  private dropClosedBgs() {
    for (const [bmp, tex] of this.bgTex)
      if (!bmp.width) {
        this.gl.deleteTexture(tex);
        this.bgTex.delete(bmp);
      }
  }

  /**
   * Draws a selection's strokes, untransformed, into their own screen-sized picture. While the
   * selection is dragged, `present` shows that picture under the drag transform instead of
   * redrawing every stroke each frame.
   */
  drawSelection(items: Iterable<DrawItem>, objects: ObjectDraw[] = []) {
    const gl = this.gl;
    this.sel ??= target(gl, gl.RGBA8, this.w, this.h, gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sel.fbo);
    gl.viewport(0, 0, this.w, this.h);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.selMat = this.mat.slice();
    if (objects.length) this.drawObjects(this.sel, objects);
    for (const it of items) this.draw(this.sel, { ...it, def: it.def.blend === "multiply" ? { ...it.def, blend: "normal" } : it.def }, true);
  }

  /** Add one finished stroke to the committed layer. */
  append(item: DrawItem) {
    this.draw(this.layer, item, true);
    if (this.job) this.job.slicer.push(() => this.draw(this.layer, item, true)); // and onto the picture being built
  }

  /**
   * Composite the layer plus in-progress strokes to the screen. If the view moved
   * since the last rebuild, the layer is resampled under the new view (cheap, a bit
   * soft) until the caller rebuilds it.
   */
  present(active: DrawItem[], selXf: Float32Array | null = null) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.w, this.h);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null); // full-screen passes take no attributes
    gl.useProgram(this.blit.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.blit.u.uTex, 0);
    gl.uniform1f(this.blit.u.uH, this.h);
    // While the layer is stale (resampled after a move, or rebuilding), the overview fills in around it.
    const under = this.ov && (this.job || !sameMat(this.layerMat, this.mat));
    if (under) {
      gl.bindTexture(gl.TEXTURE_2D, this.ov!.front.tex);
      gl.uniformMatrix3fv(this.blit.u.uM, false, mul3(this.ov!.mat, this.inv));
      gl.uniform2f(this.blit.u.uSize, this.ov!.w, this.ov!.h);
      gl.uniform4f(this.blit.u.uOutside, this.backdrop[0], this.backdrop[1], this.backdrop[2], 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.bindTexture(gl.TEXTURE_2D, this.layer.tex);
    gl.uniformMatrix3fv(this.blit.u.uM, false, mul3(this.layerMat, this.inv));
    gl.uniform2f(this.blit.u.uSize, this.w, this.h);
    if (under) gl.uniform4f(this.blit.u.uOutside, 0, 0, 0, 0);
    else gl.uniform4f(this.blit.u.uOutside, this.backdrop[0], this.backdrop[1], this.backdrop[2], 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
    if (selXf && this.sel) {
      // Moving a selection: show its cached picture under the drag transform (world space).
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindTexture(gl.TEXTURE_2D, this.sel.tex);
      gl.uniformMatrix3fv(this.blit.u.uM, false, mul3(this.selMat, mul3(inv3(selXf), this.inv)));
      gl.uniform4f(this.blit.u.uOutside, 0, 0, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.disable(gl.BLEND);
    }
    for (const it of active) if (it.count) this.draw(null, it, false);
    gl.flush();
  }

  private brushTexture(sha: string | null): WebGLTexture | null {
    if (!sha) return null;
    const t = this.textures.get(sha);
    if (t) return typeof t === "string" ? null : t;
    const png = assetBytes(sha);
    if (!png) {
      // Fetch it from the brush library once; draw procedurally meanwhile (or for good, if it is missing).
      this.textures.set(sha, "loading");
      loadAsset(sha).then((b) => {
        if (this.textures.get(sha) !== "loading") return;
        this.textures.delete(sha);
        if (b) this.onAsset?.();
        else this.textures.set(sha, "missing");
      });
      return null;
    }
    if (!imageFits(png)) {
      this.textures.set(sha, "missing"); // never decode a PNG bomb
      return null;
    }
    this.textures.set(sha, "loading");
    createImageBitmap(new Blob([png as BlobPart], { type: "image/png" }))
      .then((bmp) => {
        // Large images (from packs, or imported at high quality) are scaled to what this device keeps.
        const k = imageMax("gpu") / Math.max(bmp.width, bmp.height);
        if (k >= 1) return bmp;
        const w = Math.max(1, Math.round(bmp.width * k));
        const h = Math.max(1, Math.round(bmp.height * k));
        return createImageBitmap(bmp, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" }).finally(() => bmp.close());
      })
      .then((bmp) => {
      if (this.textures.get(sha) !== "loading") return; // context was restored meanwhile
      const gl = this.gl;
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      this.textures.set(sha, tex);
      this.onAsset?.();
    }, () => this.textures.set(sha, "missing")); // undecodable: don't retry on every draw
    return null;
  }

  private draw(dst: Target | null, it: DrawItem, cacheable: boolean) {
    const def = it.def;
    if (def.eraser) return; // eraser strokes cut others; they never paint
    const gl = this.gl;
    const [ox, oy] = it.off ?? [0, 0];
    const xf = it.xf ?? IDENT3;
    const xs = Math.sqrt(Math.abs(xf[0] * xf[4] - xf[1] * xf[3]));
    const b = xfBounds(xf, it.bbox);
    const [sx0, sy0, sx1, sy1] = screenBounds(this.view, [b[0] + ox, b[1] + oy, b[2] + ox, b[3] + oy]);
    const d = this.dpr;
    const c0 = this.clip ?? [0, 0, this.w, this.h];
    const x0 = Math.max(c0[0], Math.floor(sx0 * d) - 2);
    const y0 = Math.max(c0[1], Math.floor(sy0 * d) - 2);
    const x1 = Math.min(c0[2], Math.ceil(sx1 * d) + 2);
    const y1 = Math.min(c0[3], Math.ceil(sy1 * d) + 2);
    if (x1 <= x0 || y1 <= y0) return;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x0, this.h - y1, x1 - x0, y1 - y0);
    gl.viewport(0, 0, this.w, this.h);

    // Pass 1: premultiplied coverage into scratch. MAX keeps overlaps from darkening (pens, pencils);
    // buildup brushes (airbrush, watercolour) layer their dabs instead.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scratch.fbo);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    if (def.buildup) {
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      gl.blendEquation(gl.MAX);
      gl.blendFunc(gl.ONE, gl.ONE);
    }
    const s = it.ribbon ? this.capsule : this.stamp;
    gl.useProgram(s.p);
    gl.uniformMatrix3fv(s.u.uView, false, this.mat);
    gl.uniformMatrix3fv(s.u.uInv, false, this.inv);
    gl.uniform2f(s.u.uSize, this.w, this.h);
    gl.uniform1f(s.u.uScale, this.view.scale * d);
    gl.uniform2f(s.u.uOff, ox, oy);
    gl.uniformMatrix3fv(s.u.uXf, false, xf);
    gl.uniform1f(s.u.uXs, xs);
    const c = it.clip ?? NO_CLIP;
    gl.uniform4f(s.u.uClip, c.x, c.y, c.x + c.w, c.y + c.h);
    gl.uniform3fv(s.u.uColor, this.rgbFor(it.color, it.flip && def.blend !== "multiply"));
    const grainTex = this.brushTexture(def.grain.image);
    gl.uniform4f(s.u.uGrain, def.grain.strength, def.grain.scale, def.grain.mode === "stamped" ? 1 : 0, grainTex ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, grainTex);
    gl.uniform1i(s.u.uGrainTex, 1);
    if (!it.ribbon) {
      const tipTex = this.brushTexture(def.tip.image);
      gl.uniform3f(s.u.uTip, def.tip.hardness, def.tip.roundness, tipTex ? 1 : 0);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, tipTex);
      gl.uniform1i(s.u.uTipTex, 2);
    }
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, cacheable ? this.buffer(it) : this.upload(it));
    // Level of detail: every k-th stamp (capsule node) of a stroke a few pixels wide.
    const k = this.lod && (dst === this.layer || dst === this.group) ? lodStep(2 * (it.reach ?? Infinity) * xs * this.view.scale * d, it.count, def.buildup) : 1;
    const n = Math.ceil(it.count / k);
    const B = STAMP_STRIDE * 4 * k;
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, B, 0);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, B, 16);
    // Capsules: B is the next node; a one-node stroke pairs the node with itself (a dot).
    const next = it.ribbon && n > 1 ? B : 0;
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, B, next);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, B, next + 16);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, it.ribbon ? Math.max(1, n - 1) : n);

    // Pass 2: composite onto the destination.
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fbo : null);
    gl.blendEquation(gl.FUNC_ADD);
    // A translucent layer's group starts transparent, where multiply would erase the stroke: draw it normally there.
    const [bs, bd] = blendFor(def.blend, !!it.flip, dst === this.group);
    gl.blendFunc(gl[bs], gl[bd]);
    const cp = this.composite;
    gl.bindVertexArray(null);
    gl.useProgram(cp.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.scratch.tex);
    gl.uniform1i(cp.u.uCov, 0);
    // Screened highlights read fainter on dark paper than multiplied ones on light: strengthen them.
    const boost = it.flip && bs === "ONE" && bd === "ONE_MINUS_SRC_COLOR" ? SCREEN_BOOST : 1;
    gl.uniform1f(cp.u.uOpacity, Math.min(1, def.opacity * (it.opacity ?? 1) * boost));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Frees a stroke's cached vertex buffer (its page went out of memory). */
  forget(stamps: Float32Array) {
    const c = this.cache.get(stamps);
    if (!c) return;
    this.gl.deleteBuffer(c.buf);
    this.cache.delete(stamps);
  }

  private upload(it: DrawItem): WebGLBuffer {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stream);
    gl.bufferData(gl.ARRAY_BUFFER, it.stamps.subarray(0, it.count * STAMP_STRIDE), gl.STREAM_DRAW);
    return this.stream;
  }

  private buffer(it: DrawItem): WebGLBuffer {
    const hit = this.cache.get(it.stamps);
    if (hit && hit.count === it.count) return hit.buf;
    const gl = this.gl;
    const buf = hit?.buf ?? gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, it.stamps.subarray(0, it.count * STAMP_STRIDE), gl.STATIC_DRAW);
    this.cache.set(it.stamps, { buf, count: it.count });
    return buf;
  }

  /** Colours for dark theme: flipped pages' paper, and the desk around pages. Redraw after. */
  setDark(paper: string, desk: string) {
    this.darkPaper = paper;
    this.desk = this.rgb(desk);
  }

  private rgbFor(hex: string, flip?: boolean): number[] {
    if (!flip) return this.rgb(hex);
    let c = this.flipped.get(hex);
    if (!c) this.flipped.set(hex, (c = this.rgb(flipInk(hex))));
    return c;
  }

  private rgb(hex: string): number[] {
    let c = this.colors.get(hex);
    if (!c) {
      const n = Number.parseInt(hex.slice(1), 16);
      c = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
      this.colors.set(hex, c);
    }
    return c;
  }
}

/** Bounds of a page-local box under an affine transform. */
function xfBounds(m: Float32Array, b: ArrayLike<number>): number[] {
  if (m === IDENT3) return [b[0], b[1], b[2], b[3]];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]]) {
    const tx = m[0] * x + m[3] * y + m[6];
    const ty = m[1] * x + m[4] * y + m[7];
    x0 = Math.min(x0, tx); y0 = Math.min(y0, ty); x1 = Math.max(x1, tx); y1 = Math.max(y1, ty);
  }
  return [x0, y0, x1, y1];
}

/** Inverse of a column-major 3x3 affine. */
function sameMat(a: Float32Array, b: Float32Array): boolean {
  for (let i = 0; i < 9; i++) if (a[i] !== b[i]) return false;
  return true;
}

function inv3(m: Float32Array): Float32Array {
  const det = m[0] * m[4] - m[1] * m[3] || 1e-12;
  const a = m[4] / det, b = -m[1] / det, c = -m[3] / det, d = m[0] / det;
  return new Float32Array([a, b, 0, c, d, 0, -(a * m[6] + c * m[7]), -(b * m[6] + d * m[7]), 1]);
}

/** Column-major 3x3 product a * b. */
function mul3(a: Float32Array, b: Float32Array): Float32Array {
  const o = new Float32Array(9);
  for (let c = 0; c < 3; c++)
    for (let r = 0; r < 3; r++) o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
  return o;
}

function target(gl: WebGL2RenderingContext, format: number, w: number, h: number, filter: number = gl.NEAREST): Target {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 1, format, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer()!;
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  return { tex, fbo };
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string, uniforms: string[]): Prog {
  const p = gl.createProgram()!;
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost())
      throw new Error(gl.getShaderInfoLog(sh) ?? "shader compile failed");
    gl.attachShader(p, sh);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
    throw new Error(gl.getProgramInfoLog(p) ?? "program link failed");
  const u: Prog["u"] = {};
  for (const n of uniforms) u[n] = gl.getUniformLocation(p, n);
  return { p, u };
}
