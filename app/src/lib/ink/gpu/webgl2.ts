/** The WebGL2 backend: what the renderer drew with before WebGPU, behind the `Gpu` interface. */
import { GLSL } from "./glsl";
import { LAYOUTS } from "./layout";
import type { Blend, Box, Buf, Draw, Gpu, PipelineId, Target, Tex } from "./types";

interface GlTarget extends Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
}
interface GlTex extends Tex {
  tex: WebGLTexture;
}
interface GlBuf extends Buf {
  buf: WebGLBuffer;
}

export class WebGl2Gpu implements Gpu {
  readonly kind = "webgl2";
  readonly gl: WebGL2RenderingContext;
  readonly desynchronized: boolean;
  onLost?: (recoverable: boolean) => void;
  private progs!: Record<PipelineId, WebGLProgram>;
  private ubo!: WebGLBuffer;
  private vao!: WebGLVertexArrayObject;
  private lost = (e: Event) => e.preventDefault(); // allow a restore
  private restored = () => {
    this.init();
    this.onLost?.(true);
  };

  constructor(
    readonly canvas: HTMLCanvasElement,
    /** Exports read the canvas back after the frame; the screen doesn't. */
    o: { desynchronized?: boolean } = {},
  ) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      desynchronized: o.desynchronized ?? true,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.desynchronized = gl.getContextAttributes()?.desynchronized ?? false;
    canvas.addEventListener("webglcontextlost", this.lost);
    canvas.addEventListener("webglcontextrestored", this.restored);
    this.init();
  }

  private init() {
    const gl = this.gl;
    const progs: Partial<Record<PipelineId, WebGLProgram>> = {};
    for (const id of Object.keys(GLSL) as PipelineId[]) {
      const p = program(gl, ...GLSL[id]);
      gl.useProgram(p);
      const block = gl.getUniformBlockIndex(p, "U");
      if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(p, block, 0);
      LAYOUTS[id].samplers.forEach((name, i) => gl.uniform1i(gl.getUniformLocation(p, name), i));
      progs[id] = p;
    }
    this.progs = progs as Record<PipelineId, WebGLProgram>;
    this.ubo = gl.createBuffer()!;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo);
    gl.bufferData(gl.UNIFORM_BUFFER, 256, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this.ubo);
    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    for (let i = 0; i < 4; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.bindVertexArray(null);
  }

  resize(w: number, h: number) {
    this.canvas.width = w;
    this.canvas.height = h;
  }

  target(w: number, h: number, linear: boolean): Target {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    const f = linear ? gl.LINEAR : gl.NEAREST;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { kind: "target", w, h, tex, fbo } as GlTarget;
  }

  image(src: TexImageSource, o: { repeat?: boolean } = {}): Tex {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    this.mips(o.repeat);
    return { kind: "tex", tex } as GlTex;
  }

  pixels(w: number, h: number, rgba: Uint8Array, o: { repeat?: boolean } = {}): Tex {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    this.mips(o.repeat);
    return { kind: "tex", tex } as GlTex;
  }

  private mips(repeat?: boolean) {
    const gl = this.gl;
    const wrap = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  }

  vertices(data: Float32Array, into?: Buf, stream = false): Buf {
    const gl = this.gl;
    const b = (into as GlBuf | undefined) ?? ({ kind: "buf", buf: gl.createBuffer()! } as GlBuf);
    gl.bindBuffer(gl.ARRAY_BUFFER, b.buf);
    gl.bufferData(gl.ARRAY_BUFFER, data, stream ? gl.STREAM_DRAW : gl.STATIC_DRAW);
    return b;
  }

  private bind(dst: Target | null, scissor: Box | null, vp: [number, number]) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? (dst as GlTarget).fbo : null);
    gl.viewport(0, 0, vp[0], vp[1]);
    if (!scissor) return gl.disable(gl.SCISSOR_TEST);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(scissor[0], vp[1] - scissor[3], scissor[2] - scissor[0], scissor[3] - scissor[1]);
  }

  clear(dst: Target | null, rgba: readonly number[], scissor: Box | null, viewport: [number, number]) {
    const gl = this.gl;
    this.bind(dst, scissor, viewport);
    gl.clearColor(rgba[0], rgba[1], rgba[2], rgba[3]);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  draw(d: Draw) {
    const gl = this.gl;
    this.bind(d.dst, d.scissor, d.viewport);
    this.blend(d.blend);
    gl.useProgram(this.progs[d.pipeline]);
    gl.bindBuffer(gl.UNIFORM_BUFFER, this.ubo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, d.uniforms);
    d.textures.forEach((t, i) => {
      gl.activeTexture(gl.TEXTURE0 + i);
      gl.bindTexture(gl.TEXTURE_2D, t ? (t as GlTex | GlTarget).tex : null);
    });
    const inst = d.instances;
    if (!inst) {
      gl.bindVertexArray(null);
      gl.drawArrays(d.vertices === 3 ? gl.TRIANGLES : gl.TRIANGLE_STRIP, 0, d.vertices);
      return;
    }
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, (inst.buf as GlBuf).buf);
    const B = inst.step * 4;
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, B, 0);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, B, 16);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, B, inst.next * 4);
    gl.vertexAttribPointer(3, 2, gl.FLOAT, false, B, inst.next * 4 + 16);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, inst.count);
    gl.bindVertexArray(null);
  }

  private blend(b: Blend | null) {
    const gl = this.gl;
    if (!b) return gl.disable(gl.BLEND);
    gl.enable(gl.BLEND);
    gl.blendEquation(b.op === "max" ? gl.MAX : gl.FUNC_ADD);
    gl.blendFunc(gl[b.src], gl[b.dst]);
  }

  flush() {
    this.gl.flush();
  }

  async finish() {
    this.gl.finish();
  }

  free(h: Target | Tex | Buf) {
    const gl = this.gl;
    if (h.kind === "buf") return gl.deleteBuffer((h as GlBuf).buf);
    gl.deleteTexture((h as GlTex).tex);
    if (h.kind === "target") gl.deleteFramebuffer((h as GlTarget).fbo);
  }

  destroy() {
    this.canvas.removeEventListener("webglcontextlost", this.lost);
    this.canvas.removeEventListener("webglcontextrestored", this.restored);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext(); // free the context now, not at GC
  }
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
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
  return p;
}
