import { lodStep } from "./lod";
import { Slicer } from "./slicer";
import { OVERVIEW_MAX, overviewSize } from "./overview";
import type { BrushDef } from "../brush/def";
import { STAMP_STRIDE } from "../brush/emitter";
import { assetBytes, imageFits, loadAsset, onAsset } from "../brush/assets";
import { imageMax } from "../brush/quality";
import { IDENTITY, screenBounds, viewMatrix, type View } from "./camera";
import type { Rect } from "../doc/paper";
import type { ItemBackend, ObjectDraw } from "../items/backend";
import { ruleColor, type Template } from "../doc/templates";
import { blendFor, flipInk } from "./flip";
import { TILE, textureData, textureOf } from "../doc/textures";
import { LAYOUTS } from "./gpu/layout";
import { MAX, MULTIPLY, OVER, type Blend, type Box, type Buf, type Gpu, type PipelineId, type Target, type Tex } from "./gpu/types";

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

/** Opacity gain for highlighters screened over dark pages (see blendFor). */
const SCREEN_BOOST = 1.8;
/** Around and between pages. */
const DESK = [0xe3 / 255, 0xe7 / 255, 0xe4 / 255];
const NO_CLIP: Rect = { x: -1e7, y: -1e7, w: 2e7, h: 2e7 };
const CLEAR = [0, 0, 0, 0];

export class Renderer implements ItemBackend {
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
  /** Size being drawn to: the canvas, or the overview while it is redrawn. */
  private w = 1;
  private h = 1;
  /** Canvas size, which screen-sized targets are made at. */
  private cw = 1;
  private ch = 1;
  private dpr = 1;
  private view: View = IDENTITY;
  private mat = viewMatrix(IDENTITY, 1);
  private inv = new Float32Array(9);
  /** World -> device px matrix the layer was last rebuilt with. */
  private layerMat = viewMatrix(IDENTITY, 1);
  /** Shown around the cached layer while it is resampled: desk, or paper on an infinite canvas. */
  private backdrop = DESK;
  private stream!: Buf;
  private layer!: Target;
  /** The whole picture, put on a desynchronized canvas in one draw (see `present`). */
  private whole?: Target;
  private scratch!: Target;
  /** Translucent layers draw here before compositing; created on first use. */
  private group?: Target;
  /** A progressive rebuild draws here until it swaps with `layer`; created on first use. */
  private back?: Target;
  /** While a dirty rectangle is redrawn: the device-pixel box every pass is held to. */
  private clip: Box | null = null;
  /** Rough picture of the area around the view, shown where the layer has nothing yet (`overview`). */
  private ov?: { front: Target; back: Target; w: number; h: number; mat: Float32Array };
  private ovJob?: { slicer: Slicer<() => void>; view: View; mat: Float32Array };
  private job?: { view: View; mat: Float32Array; backdrop: number[]; slicer: Slicer<() => void> };
  /** A selection's picture, and the world to device matrix it was drawn with. */
  private sel?: Target;
  private selMat = viewMatrix(IDENTITY, 1);
  private cache = new WeakMap<Float32Array, { buf: Buf; count: number }>();
  private colors = new Map<string, number[]>();
  private flipped = new Map<string, number[]>();
  /** Flipped pages' paper colour (the theme's paper) and the desk around pages. */
  private darkPaper = "#1B2022";
  private desk = DESK;
  /** Tip and grain PNGs by sha, kept so textures survive a context restore. */
  private textures = new Map<string, Tex | "loading" | "missing">();
  /** Uniform staging, one per pipeline; backends copy it during `draw`. */
  private u = Object.fromEntries(Object.entries(LAYOUTS).map(([k, l]) => [k, new Float32Array(l.size)])) as Record<PipelineId, Float32Array>;
  /** Called when an image tip or grain finishes loading, so the caller can rebuild the layer. */
  onAsset?: () => void;
  /** The GPU lost and rebuilt its resources: everything must be drawn again. */
  onReset?: () => void;
  /** The GPU is gone for good: the caller should move to another backend. */
  onFail?: () => void;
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

  /** Releases the GPU too. */
  destroy() {
    this.release();
    this.gpu.destroy();
  }

  constructor(readonly gpu: Gpu) {
    gpu.onLost = (recoverable) => {
      if (!recoverable) return this.onFail?.();
      this.init();
      this.setView(this.view);
      this.onReset?.();
    };
    this.init();
  }

  get desynchronized(): boolean {
    return this.gpu.desynchronized;
  }

  /** (Re)create all GPU resources; also called after the GPU was lost and restored. */
  init() {
    const gpu = this.gpu;
    this.cache = new WeakMap();
    this.textures = new Map();
    this.bgTex = new Map();
    this.objTex = new Map();
    this.paperTex = new Map();
    this.stream = gpu.vertices(new Float32Array(STAMP_STRIDE), undefined, true);
    this.layer = gpu.target(this.cw, this.ch, true);
    this.scratch = gpu.target(this.cw, this.ch, false);
    this.group = this.sel = this.back = this.whole = undefined;
    this.job = undefined; // a restore drops any rebuild in flight
    this.ov = undefined;
    this.ovJob = undefined;
  }

  get size() {
    return { w: this.w, h: this.h };
  }

  resize(cssW: number, cssH: number, dpr: number) {
    const w = Math.max(1, Math.round(cssW * dpr));
    const h = Math.max(1, Math.round(cssH * dpr));
    if (w === this.cw && h === this.ch && dpr === this.dpr) return;
    const gpu = this.gpu;
    gpu.resize(w, h);
    this.w = this.cw = w;
    this.h = this.ch = h;
    this.dpr = dpr;
    this.cancelRebuild();
    for (const t of [this.layer, this.scratch, this.group, this.sel, this.back, this.whole]) if (t) gpu.free(t);
    this.group = this.sel = this.back = this.whole = undefined;
    this.layer = gpu.target(w, h, true);
    this.scratch = gpu.target(w, h, false);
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
    this.back ??= this.gpu.target(this.cw, this.ch, true);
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
    const box: Box = [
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
    }
  }

  /**
   * Start redrawing the overview of world rectangle `bounds` (level of detail forced), in slices
   * run by `stepOverview`; it swaps in when done, so a half-drawn overview never shows.
   */
  refreshOverview(bounds: Rect, pages: PageDraw[], groups: Iterable<DrawGroup>, top: ObjectDraw[] = []) {
    if (!this.ovOn) return;
    const gpu = this.gpu;
    const [w, h] = overviewSize(bounds, Math.min(OVERVIEW_MAX, this.cw, this.ch)); // the scratch target must cover it
    if (!this.ov || this.ov.w !== w || this.ov.h !== h) {
      this.dropOverview();
      this.ov = { front: gpu.target(w, h, true), back: gpu.target(w, h, true), w, h, mat: new Float32Array(9) };
      gpu.clear(this.ov.front, [...this.backdrop, 1], null, [w, h]);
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
    for (const t of this.ov ? [this.ov.front, this.ov.back] : []) this.gpu.free(t);
    this.ov = undefined;
    this.ovJob = undefined;
  }

  cancelRebuild() {
    this.job?.slicer.clear();
    this.job = undefined;
  }

  get rebuilding(): boolean {
    return !!this.job;
  }

  private get vp(): [number, number] {
    return [this.w, this.h];
  }

  private backdropOf(pages: PageDraw[]): number[] {
    return pages[0]?.unbounded ? this.rgb(pages[0].flip ? this.darkPaper : pages[0].color) : this.desk;
  }

  /** The steps of a full rebuild, each drawing into whatever `layer` is when it runs. */
  private ops(pages: PageDraw[], groups: Iterable<DrawGroup>, top: ObjectDraw[]): (() => void)[] {
    const gpu = this.gpu;
    const backdrop = this.backdropOf(pages);
    const ops: (() => void)[] = [
      () => {
        gpu.clear(this.layer, [...backdrop, 1], this.clip, this.vp);
        this.dropClosedBgs();
        for (const pg of pages) this.drawPage(pg);
      },
    ];
    for (const g of groups) {
      if (g.opacity <= 0) continue;
      if (g.opacity >= 1) {
        if (g.objects?.length) ops.push(() => this.drawObjects(this.layer, g.objects!));
        for (const run of chunks(g.items)) ops.push(() => this.drawRun(this.layer, run));
        continue;
      }
      const items = [...g.items];
      if (!items.length && !g.objects?.length) continue;
      ops.push(() => {
        this.group ??= gpu.target(this.cw, this.ch, false);
        gpu.clear(this.group, CLEAR, this.clip, this.vp);
        if (g.objects?.length) this.drawObjects(this.group, g.objects);
      });
      for (const run of chunks(items)) ops.push(() => this.drawRun(this.group!, run));
      ops.push(() => {
        const u = this.u.composite;
        LAYOUTS.composite.set(u, "uOpacity", g.opacity);
        gpu.draw({ dst: this.layer, viewport: this.vp, pipeline: "composite", blend: OVER, scissor: this.clip, uniforms: u, textures: [this.group!], vertices: 3 });
      });
    }
    if (top.length) ops.push(() => this.drawObjects(this.layer, top));
    return ops;
  }

  // ---- page objects (ItemBackend) ----------------------------------------

  private objTex = new Map<string, Tex>();

  texture(key: string, src: TexImageSource) {
    const old = this.objTex.get(key);
    if (old) this.gpu.free(old);
    this.objTex.set(key, this.gpu.image(src));
  }

  has(key: string): boolean {
    return this.objTex.has(key);
  }

  drop(key: string) {
    const tex = this.objTex.get(key);
    if (tex) this.gpu.free(tex);
    this.objTex.delete(key);
  }

  /** Draws into the layer target with the current view (used outside rebuild, e.g. by exports). */
  drawQuad(src: string | ImageBitmap, corners: number[], uv: [number, number, number, number], clip: Rect, opacity: number) {
    this.drawObjects(this.layer, [{ src, corners, uv, clip, opacity }]);
  }

  private drawObjects(dst: Target, objs: ObjectDraw[]) {
    const L = LAYOUTS.quad;
    const u = this.u.quad;
    L.set(u, "uView", this.mat);
    L.set(u, "uSize", [this.w, this.h]);
    for (const o of objs) {
      const tex = typeof o.src === "string" ? this.objTex.get(o.src) : o.src.width ? this.bgTexture(o.src) : undefined;
      if (!tex) continue;
      const c = o.corners;
      const [u0, v0, u1, v1] = o.uv;
      // Strip order: top-left, top-right, bottom-left, bottom-right.
      L.set(u, "uQ01", [c[0], c[1], c[2], c[3]]);
      L.set(u, "uQ23", [c[6], c[7], c[4], c[5]]);
      L.set(u, "uUv01", [u0, v0, u1, v0]);
      L.set(u, "uUv23", [u0, v1, u1, v1]);
      L.set(u, "uClip", [o.clip.x, o.clip.y, o.clip.x + o.clip.w, o.clip.y + o.clip.h]);
      L.set(u, "uOpacity", o.opacity);
      this.gpu.draw({ dst, viewport: this.vp, pipeline: "quad", blend: OVER, scissor: this.clip, uniforms: u, textures: [tex], vertices: 4 });
    }
  }

  private drawPage(pg: PageDraw) {
    const L = LAYOUTS.page;
    const u = this.u.page;
    const t = pg.template;
    const r = pg.rect;
    L.set(u, "uRect", [r.x, r.y, pg.unbounded ? 0 : r.w, r.h]);
    L.set(u, "uView", this.mat);
    L.set(u, "uInv", this.inv);
    L.set(u, "uSize", [this.w, this.h]);
    const paper = pg.flip ? this.darkPaper : pg.color;
    L.set(u, "uPaper", this.rgb(paper));
    L.set(u, "uInk", this.rgb(ruleColor(paper)));
    L.set(u, "uScale", this.view.scale * this.dpr);
    L.set(u, "uPx", this.dpr);
    L.set(u, "uRule", [t.rule?.every ?? 0, t.rule?.top ?? 0]);
    L.set(u, "uGrid", t.grid ?? 0);
    L.set(u, "uDots", t.dots ?? 0);
    L.set(u, "uMargin", t.margin ?? 0);
    L.set(u, "uFooter", t.footer ?? 0);
    L.set(u, "uStaff", [t.staff?.gap ?? 0, t.staff?.every ?? 1, t.staff?.top ?? 0]);
    const bg = pg.bg && pg.bg.width ? this.bgTexture(pg.bg) : null;
    L.set(u, "uHasBg", bg ? 1 : 0);
    const tex = pg.texture && !pg.flip ? this.paperTexture(pg.texture) : null;
    L.set(u, "uHasTex", tex ? 1 : 0);
    this.gpu.draw({ dst: this.layer, viewport: this.vp, pipeline: "page", blend: null, scissor: this.clip, uniforms: u, textures: [bg, tex], vertices: 4 });
    if (pg.marks?.length) this.drawMarks(pg.marks);
  }

  /** Highlights multiply over the page (the layer is opaque here), so text stays dark. */
  private drawMarks(marks: { quads: number[]; color: string }[]) {
    const L = LAYOUTS.mark;
    const u = this.u.mark;
    L.set(u, "uView", this.mat);
    L.set(u, "uSize", [this.w, this.h]);
    for (const m of marks) {
      const [r, g, b] = this.rgb(m.color);
      L.set(u, "uColor", [r, g, b, MARK_ALPHA]);
      for (let k = 0; k + 7 < m.quads.length; k += 8) {
        L.set(u, "uQ01", m.quads.slice(k, k + 4));
        L.set(u, "uQ23", m.quads.slice(k + 4, k + 8));
        this.gpu.draw({ dst: this.layer, viewport: this.vp, pipeline: "mark", blend: MULTIPLY, scissor: this.clip, uniforms: u, textures: [], vertices: 4 });
      }
    }
  }

  /** Page background textures, one per bitmap; the bitmap cache owns (and closes) the bitmaps. */
  private bgTex = new Map<ImageBitmap, Tex>();

  private paperTex = new Map<string, Tex>();

  /** A paper texture's tile, uploaded once, repeating, mipmapped so it doesn't shimmer zoomed out. */
  private paperTexture(id: string): Tex | null {
    let t = this.paperTex.get(id);
    if (t) return t;
    if (!textureOf(id)) return null;
    t = this.gpu.pixels(TILE, TILE, new Uint8Array(textureData(id).buffer), { repeat: true });
    this.paperTex.set(id, t);
    return t;
  }

  private bgTexture(bmp: ImageBitmap): Tex {
    let tex = this.bgTex.get(bmp);
    if (tex) return tex;
    tex = this.gpu.image(bmp);
    this.bgTex.set(bmp, tex);
    return tex;
  }

  /** A closed ImageBitmap reports a zero size: its texture goes too. */
  private dropClosedBgs() {
    for (const [bmp, tex] of this.bgTex)
      if (!bmp.width) {
        this.gpu.free(tex);
        this.bgTex.delete(bmp);
      }
  }

  /**
   * Draws a selection's strokes, untransformed, into their own screen-sized picture. While the
   * selection is dragged, `present` shows that picture under the drag transform instead of
   * redrawing every stroke each frame.
   */
  drawSelection(items: Iterable<DrawItem>, objects: ObjectDraw[] = []) {
    this.sel ??= this.gpu.target(this.cw, this.ch, true);
    this.gpu.clear(this.sel, CLEAR, null, this.vp);
    this.selMat = this.mat.slice();
    if (objects.length) this.drawObjects(this.sel, objects);
    this.drawRun(this.sel, [...items].map((it) => (it.def.blend === "multiply" ? { ...it, def: { ...it.def, blend: "normal" } } : it)));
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
    const L = LAYOUTS.blit;
    const u = this.u.blit;
    // A desynchronized canvas can reach the screen mid-draw: after the layer, before the ink, so live ink
    // blinked out for a frame now and then. Compose off screen, and no such moment exists.
    let dst = this.gpu.desynchronized ? (this.whole ??= this.gpu.target(this.cw, this.ch, false)) : null;
    const blit = (tex: Target, m: Float32Array, w: number, h: number, outside: number[], blend: typeof OVER | null) => {
      L.set(u, "uM", m);
      L.set(u, "uSize", [w, h]);
      L.set(u, "uH", this.h);
      L.set(u, "uOutside", outside);
      this.gpu.draw({ dst, viewport: this.vp, pipeline: "blit", blend, scissor: null, uniforms: u, textures: [tex], vertices: 3 });
    };
    const bd = [...this.backdrop, 1];
    // While the layer is stale (resampled after a move, or rebuilding), the overview fills in around it.
    const under = this.ov && (this.job || !sameMat(this.layerMat, this.mat));
    if (under) blit(this.ov!.front, mul3(this.ov!.mat, this.inv), this.ov!.w, this.ov!.h, bd, null);
    blit(this.layer, mul3(this.layerMat, this.inv), this.w, this.h, under ? CLEAR : bd, under ? OVER : null);
    // Moving a selection: show its cached picture under the drag transform (world space).
    if (selXf && this.sel) blit(this.sel, mul3(this.selMat, mul3(inv3(selXf), this.inv)), this.w, this.h, CLEAR, OVER);
    for (const it of active) if (it.count) this.draw(dst, it, false);
    if (dst) {
      dst = null;
      blit(this.whole!, IDENT3, this.w, this.h, bd, null);
    }
    this.gpu.flush();
  }

  private brushTexture(sha: string | null): Tex | null {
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
        if (this.textures.get(sha) !== "loading") return; // the GPU was restored meanwhile
        this.textures.set(sha, this.gpu.image(bmp, { repeat: true }));
        this.onAsset?.();
      }, () => this.textures.set(sha, "missing")); // undecodable: don't retry on every draw
    return null;
  }

  private draw(dst: Target | null, it: DrawItem, cacheable: boolean) {
    const p = this.prep(dst, it, cacheable, 0);
    if (!p) return;
    this.gpu.clear(this.scratch, CLEAR, p.box, this.vp);
    this.cover(p);
    this.comp(dst, p);
  }

  /**
   * Draws strokes in order, batching runs whose boxes don't overlap: all their coverage passes,
   * then all their composites. Each stroke still has scratch to itself inside its own box, so the
   * picture is the same as one at a time, with two target switches per run instead of per stroke
   * (a WebGPU render pass each).
   */
  private drawRun(dst: Target | null, items: Iterable<DrawItem>) {
    const run: Prep[] = [];
    const flush = () => {
      if (!run.length) return;
      // Composites read scratch only inside their own boxes, so one whole (fast) clear serves the run.
      this.gpu.clear(this.scratch, CLEAR, null, [this.scratch.w, this.scratch.h]);
      for (const p of run) this.cover(p);
      for (const p of run) this.comp(dst, p);
      run.length = 0;
    };
    for (const it of items) {
      if (run.length && run.length >= RUN) flush();
      const slot = run.length;
      const p = this.prep(dst, it, true, slot);
      if (!p) continue;
      if (run.some((q) => overlaps(q.box, p.box))) {
        // It overlaps the run: draw the run, then start the next one with p (moved to slot 0).
        flush();
        [this.preps[0], this.preps[slot]] = [p, this.preps[0]];
      }
      run.push(p);
    }
    flush();
  }

  /** Preps for one run; each keeps its own uniforms until the run is drawn. */
  private preps: Prep[] = [];

  /** Everything a stroke's two passes need, or null when it is off the target. */
  private prep(dst: Target | null, it: DrawItem, cacheable: boolean, slot: number): Prep | null {
    const def = it.def;
    if (def.eraser) return null; // eraser strokes cut others; they never paint
    const [ox, oy] = it.off ?? [0, 0];
    const xf = it.xf ?? IDENT3;
    const xs = Math.sqrt(Math.abs(xf[0] * xf[4] - xf[1] * xf[3]));
    const b = xfBounds(xf, it.bbox);
    const [sx0, sy0, sx1, sy1] = screenBounds(this.view, [b[0] + ox, b[1] + oy, b[2] + ox, b[3] + oy]);
    const d = this.dpr;
    const c0 = this.clip ?? [0, 0, this.w, this.h];
    const box: Box = [
      Math.max(c0[0], Math.floor(sx0 * d) - 2),
      Math.max(c0[1], Math.floor(sy0 * d) - 2),
      Math.min(c0[2], Math.ceil(sx1 * d) + 2),
      Math.min(c0[3], Math.ceil(sy1 * d) + 2),
    ];
    if (box[2] <= box[0] || box[3] <= box[1]) return null;
    const id = it.ribbon ? "capsule" : "stamp";
    const L = LAYOUTS[id];
    const p = (this.preps[slot] ??= { box, id, u: new Float32Array(L.size), textures: [], inst: null!, buildup: false, blend: OVER, opacity: 1 });
    const u = p.u;
    L.set(u, "uView", this.mat);
    L.set(u, "uInv", this.inv);
    L.set(u, "uSize", [this.w, this.h]);
    L.set(u, "uScale", this.view.scale * d);
    L.set(u, "uOff", [ox, oy]);
    L.set(u, "uXf", xf);
    L.set(u, "uXs", xs);
    const c = it.clip ?? NO_CLIP;
    L.set(u, "uClip", [c.x, c.y, c.x + c.w, c.y + c.h]);
    L.set(u, "uColor", this.rgbFor(it.color, it.flip && def.blend !== "multiply"));
    const grainTex = this.brushTexture(def.grain.image);
    L.set(u, "uGrain", [def.grain.strength, def.grain.scale, def.grain.mode === "stamped" ? 1 : 0, grainTex ? 1 : 0]);
    const textures: (Tex | null)[] = [grainTex];
    if (!it.ribbon) {
      const tipTex = this.brushTexture(def.tip.image);
      L.set(u, "uTip", [def.tip.hardness, def.tip.roundness, tipTex ? 1 : 0]);
      textures.push(tipTex);
    }
    // Level of detail: every k-th stamp (capsule node) of a stroke a few pixels wide.
    const k = this.lod && (dst === this.layer || dst === this.group) ? lodStep(2 * (it.reach ?? Infinity) * xs * this.view.scale * d, it.count, def.buildup) : 1;
    const n = Math.ceil(it.count / k);
    const step = STAMP_STRIDE * k;
    // Capsules: the second node is the next one; a one-node stroke pairs the node with itself (a dot).
    const next = it.ribbon && n > 1 ? step : 0;
    L.set(u, "uStep", step);
    L.set(u, "uNext", next);
    // A translucent layer's group starts transparent, where multiply would erase the stroke: draw it normally there.
    const [bs, bd] = blendFor(def.blend, !!it.flip, dst === this.group);
    // Screened highlights read fainter on dark paper than multiplied ones on light: strengthen them.
    const boost = it.flip && bs === "ONE" && bd === "ONE_MINUS_SRC_COLOR" ? SCREEN_BOOST : 1;
    p.box = box;
    p.id = id;
    p.textures = textures;
    p.inst = { buf: cacheable ? this.buffer(it) : this.upload(it), count: it.ribbon ? Math.max(1, n - 1) : n, step, next };
    p.buildup = def.buildup;
    p.blend = { op: "add", src: bs, dst: bd };
    p.opacity = Math.min(1, def.opacity * (it.opacity ?? 1) * boost);
    return p;
  }

  /** Pass 1: premultiplied coverage into scratch. MAX keeps overlaps from darkening (pens, pencils); buildup brushes (airbrush, watercolour) layer their dabs instead. */
  private cover(p: Prep) {
    const vp = this.vp;
    this.gpu.draw({ dst: this.scratch, viewport: vp, pipeline: p.id, blend: p.buildup ? OVER : MAX, scissor: p.box, uniforms: p.u, textures: p.textures, vertices: 4, instances: p.inst });
  }

  /** Pass 2: composite the coverage onto the destination. */
  private comp(dst: Target | null, p: Prep) {
    const cu = this.u.composite;
    LAYOUTS.composite.set(cu, "uOpacity", p.opacity);
    this.gpu.draw({ dst, viewport: this.vp, pipeline: "composite", blend: p.blend, scissor: p.box, uniforms: cu, textures: [this.scratch], vertices: 3 });
  }

  /** Frees a stroke's cached vertex buffer (its page went out of memory). */
  forget(stamps: Float32Array) {
    const c = this.cache.get(stamps);
    if (!c) return;
    this.gpu.free(c.buf);
    this.cache.delete(stamps);
  }

  private upload(it: DrawItem): Buf {
    return (this.stream = this.gpu.vertices(it.stamps.subarray(0, it.count * STAMP_STRIDE), this.stream, true));
  }

  private buffer(it: DrawItem): Buf {
    const hit = this.cache.get(it.stamps);
    if (hit && hit.count === it.count) return hit.buf;
    const buf = this.gpu.vertices(it.stamps.subarray(0, it.count * STAMP_STRIDE), hit?.buf);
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

/** Strokes per batched run (and per rebuild slice op). */
const RUN = 32;

interface Prep {
  box: Box;
  id: "stamp" | "capsule";
  u: Float32Array;
  textures: (Tex | null)[];
  inst: { buf: Buf; count: number; step: number; next: number };
  buildup: boolean;
  blend: Blend;
  opacity: number;
}

function overlaps(a: Box, b: Box): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

/** Splits items into lists of at most RUN, for rebuild ops. */
function chunks(items: Iterable<DrawItem>): DrawItem[][] {
  const out: DrawItem[][] = [];
  let cur: DrawItem[] = [];
  for (const it of items) {
    cur.push(it);
    if (cur.length === RUN) {
      out.push(cur);
      cur = [];
    }
  }
  if (cur.length) out.push(cur);
  return out;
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

function sameMat(a: Float32Array, b: Float32Array): boolean {
  for (let i = 0; i < 9; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Inverse of a column-major 3x3 affine. */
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
