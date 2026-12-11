/**
 * The WebGPU backend. Draws are recorded into one command encoder and submitted by `flush`.
 * Uniforms go into a ring of 256-byte slots (one per draw, bound with a dynamic offset), because
 * `queue.writeBuffer` lands before the whole submission: draws sharing one slot would all see its
 * last value. Freed resources are destroyed only after the submission that may still use them.
 */
import { LAYOUTS } from "./layout";
import { MIP, WGSL } from "./wgsl";
import type { Blend, Box, Buf, Draw, Factor, Gpu, PipelineId, Target, Tex } from "./types";

interface WgTex extends Tex {
  id: number;
  tex: GPUTexture;
  view: GPUTextureView;
  repeat: boolean;
}
interface WgTarget extends Target {
  id: number;
  tex: GPUTexture;
  view: GPUTextureView;
  linear: boolean;
}
interface WgBuf extends Buf {
  buf: GPUBuffer;
  group?: GPUBindGroup;
}

const FORMAT: GPUTextureFormat = "rgba8unorm";
// Flag values from the WebGPU spec (TypeScript's DOM lib types the API but not these globals).
const STAGE = { VERTEX: 1, FRAGMENT: 2 };
const BUFFER = { COPY_DST: 0x8, UNIFORM: 0x40, STORAGE: 0x80 };
const TEXTURE = { COPY_DST: 0x2, TEXTURE_BINDING: 0x4, RENDER_ATTACHMENT: 0x10 };
const SLOT = 256;
const SLOTS = 8192;
const FACTOR: Record<Factor, GPUBlendFactor> = {
  ZERO: "zero",
  ONE: "one",
  ONE_MINUS_SRC_ALPHA: "one-minus-src-alpha",
  DST_COLOR: "dst",
  ONE_MINUS_SRC_COLOR: "one-minus-src",
};

/** Gets a (new) device; `webgpu.ts` asks again after a loss. */
export type DeviceSource = () => Promise<GPUDevice | null>;

export class WebGpuGpu implements Gpu {
  readonly kind = "webgpu";
  /** WebGPU canvases have no low-latency mode. */
  readonly desynchronized = false;
  onLost?: (recoverable: boolean) => void;
  private ctx: GPUCanvasContext;
  private format: GPUTextureFormat;
  private ids = 0;
  private gone = false;
  private modules!: Record<PipelineId, GPUShaderModule>;
  private layouts!: { u: Record<PipelineId, GPUBindGroupLayout>; tex: Record<PipelineId, GPUBindGroupLayout | null>; st: GPUBindGroupLayout };
  private pipelines = new Map<string, GPURenderPipeline>();
  private samplers!: { clamp: GPUSampler; repeat: GPUSampler; nearest: GPUSampler; linear: GPUSampler };
  private empty!: WgTex;
  private ring!: GPUBuffer;
  private staging = new Float32Array((SLOT / 4) * SLOTS);
  private used = 0;
  private uGroups!: Record<PipelineId, GPUBindGroup>;
  private texGroups = new Map<string, GPUBindGroup>();
  private mip!: { pipeline: GPURenderPipeline; sampler: GPUSampler };
  private enc: GPUCommandEncoder | null = null;
  private pass: GPURenderPassEncoder | null = null;
  private passDst: Target | null | undefined;
  /** State already set in the open pass, so repeated draws skip the calls. */
  private set: { pipeline?: GPURenderPipeline; vp?: string; tex?: GPUBindGroup; st?: GPUBindGroup } = {};
  private frame: GPUTexture | null = null;
  private graveyard: (GPUTexture | GPUBuffer)[] = [];
  private fillU = new Float32Array(LAYOUTS.fill.size);

  constructor(
    readonly canvas: HTMLCanvasElement,
    private device: GPUDevice,
    /** Asked for a new device after a loss; null gives up on WebGPU. */
    private again: DeviceSource = async () => null,
  ) {
    const ctx = canvas.getContext("webgpu") as GPUCanvasContext | null;
    if (!ctx) throw new Error("WebGPU canvas context is not available");
    this.ctx = ctx;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.init();
  }

  private init() {
    const d = this.device;
    this.ctx.configure({ device: d, format: this.format, alphaMode: "opaque" });
    this.pipelines.clear();
    this.texGroups.clear();
    this.graveyard = [];
    this.enc = this.pass = this.frame = null;
    this.used = 0;
    const vf = STAGE.VERTEX | STAGE.FRAGMENT;
    const ids = Object.keys(WGSL) as PipelineId[];
    const u = {} as Record<PipelineId, GPUBindGroupLayout>;
    const tex = {} as Record<PipelineId, GPUBindGroupLayout | null>;
    const modules = {} as Record<PipelineId, GPUShaderModule>;
    for (const id of ids) {
      modules[id] = d.createShaderModule({ code: WGSL[id], label: id });
      u[id] = d.createBindGroupLayout({
        entries: [{ binding: 0, visibility: vf, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: LAYOUTS[id].size * 4 } }],
      });
      const n = LAYOUTS[id].samplers.length;
      tex[id] = n
        ? d.createBindGroupLayout({
            entries: Array.from({ length: n }, (_, i) => [
              { binding: 2 * i, visibility: STAGE.FRAGMENT, texture: { sampleType: "float" as const } },
              { binding: 2 * i + 1, visibility: STAGE.FRAGMENT, sampler: { type: "filtering" as const } },
            ]).flat(),
          })
        : null;
    }
    this.modules = modules;
    const st = d.createBindGroupLayout({ entries: [{ binding: 0, visibility: STAGE.VERTEX, buffer: { type: "read-only-storage" } }] });
    this.layouts = { u, tex, st };
    const lin = { magFilter: "linear", minFilter: "linear" } as const;
    this.samplers = {
      clamp: d.createSampler({ ...lin, mipmapFilter: "linear" }),
      repeat: d.createSampler({ ...lin, mipmapFilter: "linear", addressModeU: "repeat", addressModeV: "repeat" }),
      linear: d.createSampler(lin),
      nearest: d.createSampler(),
    };
    this.ring = d.createBuffer({ size: SLOT * SLOTS, usage: BUFFER.UNIFORM | BUFFER.COPY_DST });
    this.uGroups = Object.fromEntries(
      ids.map((id) => [id, d.createBindGroup({ layout: u[id], entries: [{ binding: 0, resource: { buffer: this.ring, size: LAYOUTS[id].size * 4 } }] })]),
    ) as Record<PipelineId, GPUBindGroup>;
    const mipModule = d.createShaderModule({ code: MIP, label: "mip" });
    this.mip = {
      pipeline: d.createRenderPipeline({
        layout: "auto",
        vertex: { module: mipModule, entryPoint: "vs" },
        fragment: { module: mipModule, entryPoint: "fs", targets: [{ format: FORMAT }] },
      }),
      sampler: this.samplers.linear,
    };
    this.empty = this.pixels(1, 1, new Uint8Array(4)) as WgTex;
    d.lost.then((info) => this.lost(info));
  }

  private async lost(info: GPUDeviceLostInfo) {
    if (this.gone) return; // destroyed on purpose
    console.warn("WebGPU device lost:", info.reason, info.message);
    const next = await this.again().catch(() => null);
    if (!next || this.gone) return this.onLost?.(false);
    this.device = next;
    try {
      this.init();
    } catch {
      return this.onLost?.(false);
    }
    this.onLost?.(true);
  }

  resize(w: number, h: number) {
    this.canvas.width = w;
    this.canvas.height = h;
  }

  target(w: number, h: number, linear: boolean): Target {
    const tex = this.device.createTexture({
      size: [w, h],
      format: FORMAT,
      usage: TEXTURE.RENDER_ATTACHMENT | TEXTURE.TEXTURE_BINDING,
    });
    return { kind: "target", w, h, id: ++this.ids, tex, view: tex.createView(), linear } as WgTarget;
  }

  image(src: TexImageSource, o: { repeat?: boolean } = {}): Tex {
    const s = src as { width?: number; height?: number; videoWidth?: number; videoHeight?: number; displayWidth?: number; displayHeight?: number };
    const w = s.videoWidth ?? s.displayWidth ?? s.width ?? 1;
    const h = s.videoHeight ?? s.displayHeight ?? s.height ?? 1;
    const t = this.texture(w, h, o.repeat);
    this.device.queue.copyExternalImageToTexture({ source: src as GPUCopyExternalImageSource }, { texture: t.tex }, [w, h]);
    this.mips(t.tex);
    return t;
  }

  pixels(w: number, h: number, rgba: Uint8Array, o: { repeat?: boolean } = {}): Tex {
    const t = this.texture(w, h, o.repeat);
    this.device.queue.writeTexture({ texture: t.tex }, rgba as Uint8Array<ArrayBuffer>, { bytesPerRow: w * 4 }, [w, h]);
    this.mips(t.tex);
    return t;
  }

  private texture(w: number, h: number, repeat = false): WgTex {
    const tex = this.device.createTexture({
      size: [Math.max(1, w), Math.max(1, h)],
      format: FORMAT,
      mipLevelCount: Math.floor(Math.log2(Math.max(w, h, 1))) + 1,
      usage: TEXTURE.TEXTURE_BINDING | TEXTURE.COPY_DST | TEXTURE.RENDER_ATTACHMENT,
    });
    return { kind: "tex", id: ++this.ids, tex, view: tex.createView(), repeat };
  }

  /** Fills mip levels 1.. from level 0, in a submission of its own (before any draw that samples it). */
  private mips(tex: GPUTexture) {
    if (tex.mipLevelCount < 2) return;
    const d = this.device;
    const enc = d.createCommandEncoder();
    for (let l = 1; l < tex.mipLevelCount; l++) {
      const pass = enc.beginRenderPass({
        colorAttachments: [{ view: tex.createView({ baseMipLevel: l, mipLevelCount: 1 }), loadOp: "clear", storeOp: "store" }],
      });
      pass.setPipeline(this.mip.pipeline);
      pass.setBindGroup(
        0,
        d.createBindGroup({
          layout: this.mip.pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: tex.createView({ baseMipLevel: l - 1, mipLevelCount: 1 }) },
            { binding: 1, resource: this.mip.sampler },
          ],
        }),
      );
      pass.draw(3);
      pass.end();
    }
    d.queue.submit([enc.finish()]);
  }

  vertices(data: Float32Array, into?: Buf, _stream = false): Buf {
    // Always a fresh buffer: draws already recorded may still read the old contents.
    const buf = this.device.createBuffer({ size: Math.max(16, Math.ceil(data.byteLength / 4) * 4), usage: BUFFER.STORAGE, mappedAtCreation: true });
    new Float32Array(buf.getMappedRange(), 0, data.length).set(data);
    buf.unmap();
    const b = into as WgBuf | undefined;
    if (!b) return { kind: "buf", buf } as WgBuf;
    this.graveyard.push(b.buf);
    b.buf = buf;
    b.group = undefined;
    return b;
  }

  private encoder(): GPUCommandEncoder {
    return (this.enc ??= this.device.createCommandEncoder());
  }

  private endPass() {
    this.pass?.end();
    this.pass = null;
    this.set = {};
    this.passDst = undefined;
  }

  private dstView(dst: Target | null): GPUTextureView {
    if (dst) return (dst as WgTarget).view;
    this.frame ??= this.ctx.getCurrentTexture();
    return this.frame.createView();
  }

  private dstSize(dst: Target | null): [number, number] {
    return dst ? [dst.w, dst.h] : [this.canvas.width, this.canvas.height];
  }

  clear(dst: Target | null, rgba: readonly number[], scissor: Box | null, viewport: [number, number]) {
    const [w, h] = this.dstSize(dst);
    const whole = !scissor && viewport[0] >= w && viewport[1] >= h;
    if (!whole) {
      LAYOUTS.fill.set(this.fillU, "uColor", rgba);
      return this.draw({ dst, viewport, pipeline: "fill", blend: null, scissor: scissor ?? [0, 0, viewport[0], viewport[1]], uniforms: this.fillU, textures: [], vertices: 3 });
    }
    this.endPass();
    const [r, g, b, a] = rgba;
    this.pass = this.encoder().beginRenderPass({ colorAttachments: [{ view: this.dstView(dst), clearValue: { r, g, b, a }, loadOp: "clear", storeOp: "store" }] });
    this.passDst = dst;
  }

  draw(d: Draw) {
    if (this.used >= SLOTS) this.flush(); // ring full: send what we have and start over
    if (!this.pass || this.passDst !== d.dst) {
      this.endPass();
      this.pass = this.encoder().beginRenderPass({ colorAttachments: [{ view: this.dstView(d.dst), loadOp: "load", storeOp: "store" }] });
      this.passDst = d.dst;
    }
    const pass = this.pass;
    const [w, h] = this.dstSize(d.dst);
    const vw = Math.min(w, d.viewport[0]);
    const vh = Math.min(h, d.viewport[1]);
    const vpKey = `${vw},${vh}`;
    if (this.set.vp !== vpKey) pass.setViewport(0, 0, vw, vh, 0, 1);
    this.set.vp = vpKey;
    const s = d.scissor ?? [0, 0, vw, vh];
    const x0 = Math.max(0, Math.min(vw, s[0]));
    const y0 = Math.max(0, Math.min(vh, s[1]));
    const x1 = Math.max(x0, Math.min(vw, s[2]));
    const y1 = Math.max(y0, Math.min(vh, s[3]));
    if (x1 <= x0 || y1 <= y0) return;
    pass.setScissorRect(x0, y0, x1 - x0, y1 - y0);
    const pipe = this.pipeline(d.pipeline, d.blend, d.dst ? FORMAT : this.format);
    if (this.set.pipeline !== pipe) {
      pass.setPipeline(pipe);
      this.set.pipeline = pipe;
      this.set.tex = this.set.st = undefined; // a new layout may not keep them
    }
    const slot = this.used++;
    this.staging.set(d.uniforms, (slot * SLOT) / 4);
    pass.setBindGroup(0, this.uGroups[d.pipeline], [slot * SLOT]);
    const tl = this.layouts.tex[d.pipeline];
    if (tl) {
      const g = this.texGroup(d.pipeline, tl, d.textures);
      if (this.set.tex !== g) pass.setBindGroup(1, g);
      this.set.tex = g;
    }
    if (d.instances) {
      const b = d.instances.buf as WgBuf;
      b.group ??= this.device.createBindGroup({ layout: this.layouts.st, entries: [{ binding: 0, resource: { buffer: b.buf } }] });
      if (this.set.st !== b.group) pass.setBindGroup(2, b.group);
      this.set.st = b.group;
      pass.draw(4, d.instances.count);
    } else pass.draw(d.vertices);
  }

  private texGroup(id: PipelineId, layout: GPUBindGroupLayout, textures: (Tex | Target | null)[]): GPUBindGroup {
    const n = LAYOUTS[id].samplers.length;
    const ts: (WgTex | WgTarget)[] = [];
    for (let i = 0; i < n; i++) ts.push((textures[i] as WgTex | WgTarget | null) ?? this.empty);
    const key = id + ts.map((t) => t.id).join(",");
    let g = this.texGroups.get(key);
    if (g) return g;
    g = this.device.createBindGroup({
      layout,
      entries: ts.flatMap((t, i) => [
        { binding: 2 * i, resource: t.view },
        { binding: 2 * i + 1, resource: this.sampler(t) },
      ]),
    });
    this.texGroups.set(key, g);
    return g;
  }

  private sampler(t: WgTex | WgTarget): GPUSampler {
    if (t.kind === "target") return (t as WgTarget).linear ? this.samplers.linear : this.samplers.nearest;
    return (t as WgTex).repeat ? this.samplers.repeat : this.samplers.clamp;
  }

  private pipeline(id: PipelineId, b: Blend | null, format: GPUTextureFormat): GPURenderPipeline {
    const key = `${id}|${b ? `${b.op}${b.src}${b.dst}` : "-"}|${format}`;
    let p = this.pipelines.get(key);
    if (p) return p;
    const c: GPUBlendComponent | undefined = b ? { operation: b.op, srcFactor: FACTOR[b.src], dstFactor: FACTOR[b.dst] } : undefined;
    const groups = [this.layouts.u[id]];
    if (this.layouts.tex[id]) groups.push(this.layouts.tex[id]!);
    if (id === "stamp" || id === "capsule") groups.push(this.layouts.st);
    const m = this.modules[id];
    p = this.device.createRenderPipeline({
      label: key,
      layout: this.device.createPipelineLayout({ bindGroupLayouts: groups }),
      vertex: { module: m, entryPoint: "vs" },
      fragment: { module: m, entryPoint: "fs", targets: [{ format, blend: c ? { color: c, alpha: c } : undefined }] },
      primitive: { topology: id === "composite" || id === "blit" || id === "fill" ? "triangle-list" : "triangle-strip" },
    });
    this.pipelines.set(key, p);
    return p;
  }

  flush() {
    this.endPass();
    const q = this.device.queue;
    if (this.used) q.writeBuffer(this.ring, 0, this.staging, 0, (this.used * SLOT) / 4);
    if (this.enc) q.submit([this.enc.finish()]);
    this.enc = null;
    this.frame = null;
    this.used = 0;
    for (const r of this.graveyard) r.destroy();
    this.graveyard = [];
  }

  finish(): Promise<void> {
    this.flush();
    return this.device.queue.onSubmittedWorkDone();
  }

  free(h: Target | Tex | Buf) {
    if (h.kind === "buf") {
      this.graveyard.push((h as WgBuf).buf);
      return;
    }
    this.graveyard.push((h as WgTex).tex);
    const id = `${(h as WgTex).id}`;
    for (const k of this.texGroups.keys()) if (k.replace(/^[a-z]+/, "").split(",").includes(id)) this.texGroups.delete(k);
  }

  destroy() {
    this.gone = true;
    this.flush();
    this.ctx.unconfigure();
  }
}
