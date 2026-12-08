import type { Brush } from "./brushes";
import { IDENTITY, screenBounds, viewMatrix, type View } from "./camera";

export interface DrawItem {
  stamps: Float32Array;
  count: number;
  bbox: Float32Array;
  color: string;
  brush: Brush;
}

const PAPER = [0xf6 / 255, 0xf7 / 255, 0xf4 / 255];

const STAMP_VS = `#version 300 es
layout(location = 0) in vec4 aStamp; // world x, y, r, alpha
uniform mat3 uView;    // world -> device px
uniform mat3 uInv;     // device px -> world
uniform vec2 uSize;    // device px
uniform float uScale;  // world -> device px length
out vec2 vLocal;
out vec2 vWorld;
out float vR;
out float vA;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  float r = aStamp.z * uScale;
  float a = aStamp.w;
  if (r < 0.6) { a *= r / 0.6; r = 0.6; } // keep hairlines visible, fade instead of vanish
  vec2 c = (uView * vec3(aStamp.xy, 1.0)).xy;
  vec2 p = c + corner * (r + 1.0);
  vLocal = p - c;
  vWorld = (uInv * vec3(p, 1.0)).xy;
  vR = r;
  vA = a;
  gl_Position = vec4(p.x / uSize.x * 2.0 - 1.0, 1.0 - p.y / uSize.y * 2.0, 0.0, 1.0);
}`;

const STAMP_FS = `#version 300 es
precision highp float;
in vec2 vLocal;
in vec2 vWorld;
in float vR;
in float vA;
uniform float uGrain;
out vec4 o;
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
void main() {
  float cov = clamp(vR - length(vLocal) + 0.5, 0.0, 1.0) * vA;
  if (uGrain > 0.0) {
    float g = vnoise(vWorld * 0.8) * 0.6 + vnoise(vWorld * 2.3) * 0.4;
    cov *= 1.0 - uGrain * (1.0 - smoothstep(0.15, 0.75, g));
  }
  o = vec4(cov, 0.0, 0.0, 0.0);
}`;

const FULL_VS = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

const COMPOSITE_FS = `#version 300 es
precision highp float;
uniform sampler2D uCov;
uniform vec3 uColor;
uniform float uOpacity;
out vec4 o;
void main() {
  float c = texelFetch(uCov, ivec2(gl_FragCoord.xy), 0).r * uOpacity;
  o = vec4(uColor * c, c); // premultiplied; blend func picks normal vs multiply
}`;

const BLIT_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform mat3 uM;    // current device px -> layer device px (identity when the layer is fresh)
uniform vec2 uSize;
uniform vec3 uPaper;
out vec4 o;
void main() {
  vec2 q = (uM * vec3(gl_FragCoord.x, uSize.y - gl_FragCoord.y, 1.0)).xy;
  if (any(lessThan(q, vec2(0.0))) || any(greaterThan(q, uSize))) { o = vec4(uPaper, 1.0); return; }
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

export class Renderer {
  readonly gl: WebGL2RenderingContext;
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
  private composite!: Prog;
  private blit!: Prog;
  private vao!: WebGLVertexArrayObject;
  private stream!: WebGLBuffer;
  private layer!: Target;
  private scratch!: Target;
  private cache = new WeakMap<Float32Array, { buf: WebGLBuffer; count: number }>();
  private colors = new Map<string, number[]>();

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
    this.stamp = program(gl, STAMP_VS, STAMP_FS, ["uView", "uInv", "uSize", "uScale", "uGrain"]);
    this.composite = program(gl, FULL_VS, COMPOSITE_FS, ["uCov", "uColor", "uOpacity"]);
    this.blit = program(gl, FULL_VS, BLIT_FS, ["uTex", "uM", "uSize", "uPaper"]);
    this.vao = gl.createVertexArray()!;
    this.stream = gl.createBuffer()!;
    gl.bindVertexArray(this.vao);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribDivisor(0, 1);
    this.layer = target(gl, gl.RGBA8, this.w, this.h, gl.LINEAR);
    this.scratch = target(gl, gl.R8, this.w, this.h);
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
    for (const t of [this.layer, this.scratch]) {
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fbo);
    }
    this.layer = target(gl, gl.RGBA8, w, h, gl.LINEAR);
    this.scratch = target(gl, gl.R8, w, h);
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

  /** Redraw the committed layer from scratch (view change, undo, erase). */
  rebuild(items: Iterable<DrawItem>) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.layer.fbo);
    gl.viewport(0, 0, this.w, this.h);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(PAPER[0], PAPER[1], PAPER[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.layerMat = this.mat.slice();
    for (const it of items) this.draw(this.layer, it, true);
  }

  /** Add one finished stroke to the committed layer. */
  append(item: DrawItem) {
    this.draw(this.layer, item, true);
  }

  /**
   * Composite the layer plus in-progress strokes to the screen. If the view moved
   * since the last rebuild, the layer is resampled under the new view (cheap, a bit
   * soft) until the caller rebuilds it.
   */
  present(active: DrawItem[]) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.w, this.h);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null); // full-screen passes take no attributes
    gl.useProgram(this.blit.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.layer.tex);
    gl.uniform1i(this.blit.u.uTex, 0);
    gl.uniformMatrix3fv(this.blit.u.uM, false, mul3(this.layerMat, this.inv));
    gl.uniform2f(this.blit.u.uSize, this.w, this.h);
    gl.uniform3fv(this.blit.u.uPaper, PAPER);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    for (const it of active) if (it.count) this.draw(null, it, false);
    gl.flush();
  }

  private draw(dst: Target | null, it: DrawItem, cacheable: boolean) {
    const gl = this.gl;
    const [sx0, sy0, sx1, sy1] = screenBounds(this.view, it.bbox);
    const d = this.dpr;
    const x0 = Math.max(0, Math.floor(sx0 * d) - 2);
    const y0 = Math.max(0, Math.floor(sy0 * d) - 2);
    const x1 = Math.min(this.w, Math.ceil(sx1 * d) + 2);
    const y1 = Math.min(this.h, Math.ceil(sy1 * d) + 2);
    if (x1 <= x0 || y1 <= y0) return;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x0, this.h - y1, x1 - x0, y1 - y0);
    gl.viewport(0, 0, this.w, this.h);

    // Pass 1: stamp coverage into scratch with MAX, so overlapping stamps never darken.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scratch.fbo);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.MAX);
    gl.blendFunc(gl.ONE, gl.ONE);
    const s = this.stamp;
    gl.useProgram(s.p);
    gl.uniformMatrix3fv(s.u.uView, false, this.mat);
    gl.uniformMatrix3fv(s.u.uInv, false, this.inv);
    gl.uniform2f(s.u.uSize, this.w, this.h);
    gl.uniform1f(s.u.uScale, this.view.scale * d);
    gl.uniform1f(s.u.uGrain, it.brush.grain);
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, cacheable ? this.buffer(it) : this.upload(it));
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, it.count);

    // Pass 2: composite coverage × colour onto the destination.
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fbo : null);
    gl.blendEquation(gl.FUNC_ADD);
    if (it.brush.blend === "multiply") gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const c = this.composite;
    gl.bindVertexArray(null);
    gl.useProgram(c.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.scratch.tex);
    gl.uniform1i(c.u.uCov, 0);
    gl.uniform3fv(c.u.uColor, this.rgb(it.color));
    gl.uniform1f(c.u.uOpacity, it.brush.opacity);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private upload(it: DrawItem): WebGLBuffer {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.stream);
    gl.bufferData(gl.ARRAY_BUFFER, it.stamps.subarray(0, it.count * 4), gl.STREAM_DRAW);
    return this.stream;
  }

  private buffer(it: DrawItem): WebGLBuffer {
    const hit = this.cache.get(it.stamps);
    if (hit && hit.count === it.count) return hit.buf;
    const gl = this.gl;
    const buf = hit?.buf ?? gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, it.stamps.subarray(0, it.count * 4), gl.STATIC_DRAW);
    this.cache.set(it.stamps, { buf, count: it.count });
    return buf;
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
