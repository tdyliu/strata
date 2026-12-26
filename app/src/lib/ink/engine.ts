import type { BrushDef } from "../brush/def";
import { LEGACY, REDACTION_MARKER } from "../brush/defaults";
import { StampEmitter } from "../brush/emitter";
import { arcTo, cutStroke } from "../brush/erase";
import { IDENTITY, pan, pinch, rotateAt, screenBounds, toScreen, toWorld, zoomAt, type Vec, type View } from "./camera";
import { OneEuro } from "./filter";
import { frameDue } from "./fps";
import { DEFAULT_PRESSURE, compile, type PressureSpec } from "./pressure";
import * as Y from "yjs";
import { LOCAL, NoteDoc, fromY, toY, useBrush, type YStroke } from "../doc/note";
import { LatencyMeter } from "./latency";
import { NAV_SLOP, TouchTracker, type GestureEvent } from "./gestures";
import { holdDetector, recognize, shapePoints, transformShape, type ShapeSpec } from "./shapes";
import {
  IDENT, apply, applyPoints, compose, cornersOf, handleAt, invert, itemsBox, lassoPick, lassoPickItems, rotateAbout, scaleAbout, selectionBox, translate, uniformScale,
  type Affine, type Box, type Handle,
} from "./select";
import { Renderer, type DrawItem, type PageDraw } from "./renderer";
import { gpuFor } from "./gpu/pick";
import { readBg } from "../doc/background";
import { readMarks as pageMarks } from "../doc/marks";
import { bgBitmap, bgCache, onBgReady } from "../pdf/bg";
import { hitItem, readItem, type ImageItem, type Item, type StickyItem, type TextItem, type TextStyle } from "../doc/items";
import { DEFAULT_TEXT_WIDTH, canvasMeasure, commitEdit, defaultTextStyle, type Draft } from "../items/editing";
import { kindOf, shownSize } from "../items/kinds";
import { isStickyTap, newSticky, stickyHit, toggleSticky } from "../items/sticky";
import { itemEdits } from "../items/transform";
import { applyCrop, uncropped, type Edges } from "../items/crop";
import { decodeAsset } from "../items/paint";
import { strokesToImage } from "../items/toimage";
import { defaultDeps } from "../export/pdf";
import { objectDraws } from "../items/draws";
import { ItemTextures, zoomBucket } from "../items/textures";
import { isFlippable } from "../doc/textures";
import type { ObjectDraw } from "../items/backend";
import { imageQuality } from "../brush/quality";
import "../items/builtins";
import { SYNC_COST, estimateCost } from "./slicer";
import { intersects, strokeDiff, unionRect } from "./dirty";
import { overviewBounds } from "./overview";
import { PageCache, STAMP_BUDGET, nearPages } from "./pagecache";
import { Slicer } from "./slicer";
import { Laser, type LaserWire } from "./laser";
import { POINT_STRIDE, buildStroke, hitStroke, stampReach, strokeExtent, type Stroke } from "./stroke";
import { DEFAULT_ARRANGE, LEGACY_SETUP, layoutPages, origin, pageSizeOf, pageAt, spreadOf, unbounded, union, type Arrange, type Rect, type Setup } from "../doc/paper";
import { template, type Template } from "../doc/templates";
import { beginAllowed, canAppend, drawOrder, layerOf, readLayers, type Layer } from "../doc/layers";

type Curve = (p: number) => number;
/** Until the brush library (phase 4, task 10), tools are the three v0.3 brushes. */
/** "text": selecting PDF text in the overlay; on the canvas itself it pans. */
/** "laser": marks that fade away (laser.ts); they never become ink. */
export type Tool = keyof typeof LEGACY | "eraser" | "lasso" | "text" | "textbox" | "redact" | "laser";

/** The tool draws with the chosen brush (not the lasso, text select or redaction marker). */
export const brushTool = (t: Tool) => t !== "lasso" && t !== "text" && t !== "textbox" && t !== "redact" && t !== "laser";

/** Selected strokes on one page, their page-local bounds, and the transform being dragged. */
export interface Selection {
  page: number;
  /** Selected strokes. */
  ids: string[];
  /** Selected objects. */
  items: string[];
  box: Box;
  xf: Affine;
}

export type SelectionAction =
  | { kind: "color"; color: string }
  | { kind: "brush"; def: BrushDef }
  | { kind: "duplicate" }
  | { kind: "delete" }
  | { kind: "layer"; layer: string }
  | { kind: "editText" }
  | { kind: "crop" };

const wh = ([w, h]: [number, number]) => ({ w, h });

/** The selection box around strokes' bounds and objects' corners. */
function boxOf(strokes: { bbox: ArrayLike<number> }[], items: Item[]) {
  const placed = items.map((it) => ({ x: it.x, y: it.y, rot: it.rot, ...wh(shownSize(it)) }));
  return strokes.length ? itemsBox(placed, selectionBox(strokes)) : itemsBox(placed);
}

/** A typing session: an existing object (`id`) or a new text box (`draft`). */
export interface Editing {
  page: number;
  id: string | null;
  draft: Draft | null;
  kind: string;
  /** Text and style when the session began. */
  text: string;
  style: TextStyle;
  /** The box as shown (page-local), for placing the editor. */
  box: { x: number; y: number; w: number; h: number; rot: number };
  /** Sticky colour, for the editor's background. */
  color?: string;
}

export interface EngineState {
  tool: Tool;
  color: string;
  size: number;
  opacity: number;
  pressure: PressureSpec;
  canUndo: boolean;
  canRedo: boolean;
  view: View;
  drawing: boolean;
  strokes: number;
  desynchronized: boolean;
  /** Page nearest the screen centre, and the page count. */
  page: number;
  pages: number;
  setup: Setup;
  /** The current page's layers, bottom to top, and the one new strokes go on. */
  layers: Layer[];
  activeLayer: string;
  /** Set for a moment after a pen-down on a locked or hidden layer drew nothing. */
  blocked: "locked" | "hidden" | null;
  /** Net undo (negative) or redo steps of a two-finger scrub in progress. */
  scrub: number | null;
  /** A snapped shape with its handles showing. */
  shape: ShapeEdit | null;
  /** The text box or sticky being typed into. */
  editing: Editing | null;
  /** The image being cropped. */
  cropping: { page: number; item: ImageItem } | null;
  /** The lasso being drawn (screen px), and the current selection. */
  lasso: [number, number][] | null;
  /** Outlines of what the lasso being drawn holds (screen px). */
  lassoHits: [number, number][][] | null;
  selection: Selection | null;
  /** The selected objects. */
  selectedItems: Item[];
  /** At the reset zoom (page width fitted, or 100% on an infinite canvas) and upright. */
  fitted: boolean;
}

/** A page as shown: its stored map, derived strokes (page-local) and place in the stack. */
export interface PageView {
  id: string;
  y: Y.Map<unknown>;
  /** Visible strokes in draw order (layer by layer). */
  strokes: Stroke[];
  /** Page objects in array order. */
  items: Item[];
  layers: Layer[];
  rect: Rect;
  template: Template;
  /** False while a far page's strokes are not derived (`strokes` is empty until it comes near). */
  loaded: boolean;
}

/** A collaborator-visible pointer: page-local position, and the stroke in progress (x, y pairs). */
export interface LivePointer {
  x: number;
  y: number;
  page: number;
  stroke?: number[];
  color?: string;
  size?: number;
  /** The newest laser mark while it's showing. */
  laser?: LaserWire;
}

interface Active {
  pointerId: number;
  pointerType: string;
  t0: number;
  filter: OneEuro;
  emitter: StampEmitter;
  stroke: Stroke;
  page: PageView;
  off: [number, number];
  /** What to show this frame: the emitter's stamps so far. */
  shown: DrawItem;
  /** Draw-and-hold: fires once the pen rests. */
  still: { feed(x: number, y: number, t: number): boolean };
  stillTimer: number;
  last: [number, number, number];
  tried: boolean;
  /** Once snapped: the shape as recognised, where the pen was then (page-local), and the even pressure. */
  shape: { base: ShapeSpec; spec: ShapeSpec; grab: Vec; pressure: number } | null;
}

/** A shape whose handles are showing. */
export interface ShapeEdit {
  page: number;
  id: string;
  spec: ShapeSpec;
}

interface Erasing {
  pointerId: number;
  last: Vec;
  /** "partial" cuts strokes along the eraser's path; "stroke" deletes whole strokes. */
  mode: "stroke" | "partial";
  /** World-space radius; null means ERASER_RADIUS screen px. */
  rad: number | null;
  /**
   * Partial cuts made so far, shown locally and written as one transaction at pen-up, so a drag
   * along a stroke doesn't store a copy of it per pointer sample (the doc keeps deleted content).
   * Keyed by the stored stroke each cut descends from.
   */
  cuts: Map<YStroke, { arr: Y.Array<YStroke>; pieces: Stroke[] }>;
  root: Map<Stroke, YStroke>;
}

const ERASER_RADIUS = 10; // CSS px
const SETTLE_MS = 120;
/** Live ink presents straight from pen events, but no sooner than this after the last present. */
const PRESENT_MS = 7;
/** A palm's touch moved the page: put it back if it landed within this of being found out. */
const PALM_UNDO_MS = 1000;
/** Screen space kept around a page when fitting it: room for the tool rail and tab strip. */
const FIT_X = 76;
const FIT_TOP = 56;

/** Input pipeline: pointer events → smoothed world points → stamps → renderer. */
/** The page map a stored stroke lives in (stroke -> page's strokes array -> page). */
const pageMapOf = (m: YStroke) => (m.parent?.parent ?? null) as Y.Map<unknown> | null;

export class InkEngine {
  /** Every page with derived stamps, mirrored from the Yjs doc and laid out top to bottom. */
  pages: PageView[] = [];
  setup: Setup = LEGACY_SETUP;
  /** How pages are laid out on this screen (a device preference). */
  private arrange: Arrange = DEFAULT_ARRANGE;

  /** Re-lays the pages and keeps the page that was in view at the top. */
  setArrange(a: Arrange) {
    if (a.flow === this.arrange.flow && a.spread === this.arrange.spread) return;
    const at = this.pages.length ? this.currentPage() : 0;
    this.arrange = a;
    this.sync();
    if (this.pages.length) this.goToPage(at);
    this.invalidate();
  }

  /** Page i together with the page it's shown beside, as one rectangle. */
  private spreadRect(i: number): Rect | undefined {
    if (!this.pages[i]) return undefined;
    return union(spreadOf(i, this.arrange, this.pages.length).map((k) => this.pages[k].rect));
  }
  doc!: NoteDoc;
  /**
   * Derived render data per stored stroke, kept per page: pages near the view stay, the rest go
   * least recently used first once their stamps pass the budget. Y.Maps are stable, so this
   * survives undo and redo. A stroke not yet in a page (being committed) waits in `loose`.
   */
  private pageCache = new PageCache<Y.Map<unknown>, Map<YStroke, Stroke>>(
    STAMP_BUDGET,
    (m) => {
      let n = 0;
      for (const s of m.values()) n += s.stamps.byteLength;
      return n;
    },
    (_, m) => {
      for (const s of m.values()) this.renderer.forget(s.stamps);
    },
  );
  private loose = new WeakMap<YStroke, Stroke>();
  private derived = {
    get: (m: YStroke): Stroke | undefined => {
      const pm = pageMapOf(m);
      const map = pm && this.pageCache.get(pm);
      const s = map?.get(m) ?? this.loose.get(m);
      if (s && map && !map.has(m)) {
        map.set(m, s);
        this.loose.delete(m);
      }
      return s;
    },
    set: (m: YStroke, s: Stroke) => {
      const pm = pageMapOf(m);
      const map = pm && this.pageCache.get(pm);
      if (map) map.set(m, s);
      else this.loose.set(m, s);
    },
    delete: (m: YStroke) => {
      const pm = pageMapOf(m);
      if (pm) this.pageCache.get(pm)?.delete(m);
      this.loose.delete(m);
    },
  };
  private lastNear = "";
  /** True when the set of pages near the view differs from the last check. */
  private nearChanged(): boolean {
    const key = nearPages(this.pages.map((p) => p.rect), this.viewWorld()).join(",");
    if (key === this.lastNear) return false;
    this.lastNear = key;
    return true;
  }
  /** Pages near the view still waiting to be derived, loaded a few per frame. */
  private loading?: Slicer<Y.Map<unknown>>;
  readonly latency = new LatencyMeter();
  renderer: Renderer;
  view: View = IDENTITY;
  tool: Tool = "pen";
  /** Brush to draw with; null uses the legacy brush named by `tool`. Ignored while `tool` is "eraser". */
  brush: BrushDef | null = null;
  /** What the pen's side button does. The eraser end erases whole strokes only with "erase-whole". */
  penButton: "erase-cut" | "erase-whole" | "lasso" | "none" = "erase-cut";
  color = "#22282A";
  size = 4;
  /** New strokes' opacity, 0.05–1; multiplies the brush's own. */
  opacity = 1;
  /** Treat as immutable: replace via set({ pressure }) so the compiled curve stays in step. */
  pressure: PressureSpec = DEFAULT_PRESSURE;
  /** Called with raw pen pressure on every pen sample (e.g. a live marker on the curve editor). */
  onPressure: ((p: number) => void) | null = null;
  private curve: Curve = compile(DEFAULT_PRESSURE);
  /** Once a pen has touched the canvas, fingers only navigate (palm rejection). The app remembers it across launches. */
  penSeen = false;
  /** Called the first time this engine sees a pen. */
  onPenSeen: (() => void) | null = null;

  private active: Active | null = null;
  private erasing: Erasing | null = null;
  private touches = new Map<number, Vec>();
  private gesture: { ids: [number, number]; wa: Vec; wb: Vec } | null = null;
  private panning: { pointerId: number; last: Vec; waiting?: boolean } | null = null;
  private space = false;
  private rect = new DOMRect();
  private pendingInput = -1;
  private frame = 0;
  private lastFrame = 0;
  private presentedAt = -Infinity;
  /** Frame rate cap for panning and zooming; 0 = as fast as the display refreshes. */
  maxFps = 0;
  /** The pen's eraser tool means its side button (Android: MainActivity re-issues S Pen button presses so). */
  eraserIsButton = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);
  /** "Rough preview while moving": keep an overview picture under the layer. */
  get overview(): boolean {
    return this.renderer.overview;
  }
  set overview(on: boolean) {
    if (on === this.renderer.overview) return;
    this.renderer.overview = on;
    this.ovStale = true;
    this.schedule();
  }
  private layerDirty = true;
  /** View moved since the last rebuild; the layer is being resampled. */
  private viewStale = false;
  private settle = 0;
  private ro: ResizeObserver;
  /** Layer new strokes go on; null (or missing on a page) means that page's top layer. */
  activeLayer: string | null = null;
  private blocked: "locked" | "hidden" | null = null;
  private blockTimer = 0;
  /** Fingers: draw until a pen is seen (auto), always draw, or only navigate. */
  fingerMode: "auto" | "draw" | "navigate" = "auto";
  /** A still one-finger hold on the canvas (screen px): the tool wheel. */
  onHold: ((x: number, y: number) => void) | null = null;
  /** Where the pointer is (page-local) and the stroke being drawn, for collaborators: about 20 Hz, 30 Hz while drawing. */
  onLive?: (p: LivePointer | null) => void;
  /** A stroke drawn here was finished and added to the note. */
  onInk?: (page: number, id: string) => void;
  private liveAt = -Infinity;
  /** Laser marks drawn here (the laser tool); `onLaser` asks the overlay to draw them. */
  readonly laser = new Laser();
  onLaser?: () => void;
  private lasering: number | null = null;
  /** Which tools may mark the page (a guest's permissions); unset allows all. */
  allow?: (tool: Tool) => boolean;

  private emitLive(e: PointerEvent) {
    const a = this.active?.pointerId === e.pointerId ? this.active : null;
    if (!this.onLive || e.timeStamp - this.liveAt < (a ? 33 : 50)) return;
    this.liveAt = e.timeStamp;
    const [wx, wy] = toWorld(this.view, ...this.local(e));
    const page = a ? this.pages.indexOf(a.page) : pageAt(this.pages.map((p) => p.rect), wx, wy);
    if (page < 0) return;
    const [ox, oy] = origin(this.pages[page].rect);
    const out: LivePointer = { x: wx - ox, y: wy - oy, page };
    if (a && !a.shape) {
      const pts = a.stroke.points;
      const xy: number[] = [];
      for (let i = 0; i < pts.length; i += 6) xy.push(pts[i], pts[i + 1]);
      Object.assign(out, { stroke: xy, color: this.color, size: this.size });
    }
    const laser = this.laser.wire(e.timeStamp);
    if (laser) out.laser = laser;
    this.onLive(out);
  }

  /** Screen position of a page-local point, or null if the page is gone. */
  pageToScreen(page: number, x: number, y: number): Vec | null {
    const r = this.pages[page]?.rect;
    if (!r) return null;
    const [ox, oy] = origin(r);
    return toScreen(this.view, x + ox, y + oy);
  }
  private tracker = new TouchTracker((g) => this.onGesture(g));
  private tickTimer = 0;
  /** View when the first finger of this touch run landed; a tap puts it back. */
  private touchView: View = IDENTITY;
  private touchAt = 0;
  private scrub: number | null = null;
  /** Draw-and-hold delay before a stroke snaps to a shape; 0 turns snapping off. */
  holdMs = 500;
  /** What a finger held still does: start a lasso, open the tool wheel (onHold), or nothing. */
  fingerHold: "lasso" | "wheel" | "none" = "lasso";
  /** Fingers are ignored this long after the pen was last seen (palm rejection), ms. */
  set penGrace(ms: number) {
    this.tracker.graceMs = ms;
  }
  /** Snapped strokes keep their shape, so handles can come back later. */
  shapesEditable = true;
  private shapeEdit: ShapeEdit | null = null;
  /** Stored strokes left out of the layer while a live copy stands in for them (shape handles, selection). */
  private excluded = new Set<string>();
  private editing: Editing | null = null;
  private cropping: { page: number; id: string } | null = null;
  /** A pointer that went down on a sticky: if it lifts as a tap, the sticky opens or closes. */
  private stickyTap: { pointerId: number; page: number; id: string; x: number; y: number; t: number } | null = null;
  private boxing: { pointerId: number; start: Vec; page: number; at: [number, number] } | null = null;
  private textures: ItemTextures;
  /** Live copies drawn over the layer every frame. */
  private overlay: DrawItem[] = [];
  private lassoing: { pointerId: number; page: PageView; pts: number[]; screen: [number, number][]; hits?: [number, number][][]; at?: number } | null = null;
  private sel: Selection | null = null;
  /** The selection's cached picture needs redrawing. */
  private selDirty = false;
  /** Theme colours for dark pages, kept for a renderer made later (setCanvas). */
  private dark: [string, string] | null = null;
  private selDrag: { pointerId: number; handle: Handle; start: Vec; xf0: Affine } | null = null;

  constructor(
    public canvas: HTMLCanvasElement,
    private onChange: (s: EngineState) => void = () => {},
    /** false for a secondary surface (the brush editor's scratch pad): no window shortcuts. */
    private keys = true,
  ) {
    this.renderer = this.makeRenderer(canvas);
    this.textures = new ItemTextures(this.renderer, { bitmap: decodeAsset });
    this.textures.onReady = () => this.invalidate(); // an object finished painting
    this.offBg = onBgReady(() => this.invalidate()); // a page background arrived
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.listen(canvas, true);
    if (keys) {
      window.addEventListener("keydown", this.onKey);
      window.addEventListener("keyup", this.onKey);
    }
    this.load(NoteDoc.create());
    this.resize();
  }

  /** Shows another document (a tab switch), at the given view. */
  load(doc: NoteDoc, view?: View | null) {
    this.active = this.erasing = null;
    (this.doc as NoteDoc | undefined)?.pages.unobserveDeep(this.onPages);
    (this.doc as NoteDoc | undefined)?.setupMap.unobserve(this.onSetup);
    // Undo/redo stacks change after a transaction's observers run, so they report separately.
    (this.doc as NoteDoc | undefined)?.undo.off("stack-item-added", this.changed);
    (this.doc as NoteDoc | undefined)?.undo.off("stack-item-popped", this.changed);
    doc.undo.on("stack-item-added", this.changed);
    doc.undo.on("stack-item-popped", this.changed);
    this.doc = doc;
    doc.pages.observeDeep(this.onPages);
    doc.setupMap.observe(this.onSetup);
    this.sync();
    this.view = view ?? this.fitView();
    this.renderer.setView(this.view);
    this.lastNear = "";
    if (this.nearChanged()) this.sync(); // the pages near the note's own view
    this.invalidate();
  }

  /** The page nearest the screen centre (what the page manager and page counter call "this page"). */
  get page(): PageView {
    return this.pages[this.currentPage()] ?? this.pages[0];
  }

  private currentPage(): number {
    const [x, y] = toWorld(this.view, (this.rect.width || innerWidth) / 2, (this.rect.height || innerHeight) / 2);
    let best = 0;
    let dist = Infinity;
    this.pages.forEach((p, i) => {
      const r = p.rect;
      const d = Math.hypot(Math.max(r.x - x, 0, x - r.x - r.w), Math.max(r.y - y, 0, y - r.y - r.h));
      if (d < dist) [best, dist] = [i, d];
    });
    return best;
  }

  /**
   * Rebuilds the page list from the doc. Only pages near the view (and ones still cached) get
   * their strokes derived; derived strokes are reused, so this is cheap. Far pages wait, empty.
   */
  private sync() {
    this.setup = this.doc.setup;
    const ys = this.doc.pages.toArray();
    const layers = ys.map(readLayers);
    const arr = (p: Y.Map<unknown>) => p.get("strokes") as Y.Array<YStroke>;
    // Endless paper grows with its ink, so its one page is always derived first.
    const endless = this.setup.paper === "endless";
    if (endless && ys[0]) this.loadPage(ys[0]);
    let bottom = 0;
    if (endless) for (const m of arr(ys[0])?.toArray() ?? []) bottom = Math.max(bottom, this.derive(m).bbox[3]);
    const rects = layoutPages(this.setup, ys.map((p) => pageSizeOf(this.setup, p)), bottom, this.arrange);
    const near = new Set((unbounded(this.setup) ? [0] : nearPages(rects, this.viewWorld())).map((i) => ys[i]).filter(Boolean));
    this.pageCache.pin(near);
    const waiting: Y.Map<unknown>[] = [];
    for (const y of near) if (!this.pageCache.get(y)) waiting.push(y);
    // The page under the view loads now; its neighbours over the next frames.
    const shown = ys.filter((y, i) => near.has(y) && rects[i] && this.within({ rect: rects[i] } as PageView, this.viewWorld()));
    for (const y of shown) this.loadPage(y);
    const rest = waiting.filter((y) => !shown.includes(y));
    this.loading = rest.length ? new Slicer(rest) : undefined;
    // Infinite and endless notes show one page; extra pages wait until the paper is paged again.
    this.pages = rects.map((rect, i) => {
      const loaded = !!this.pageCache.get(ys[i]);
      return {
        id: String(ys[i].get("id")),
        y: ys[i],
        strokes: loaded ? drawOrder(arr(ys[i]).map(this.derive), layers[i]) : [],
        loaded,
        items: (ys[i].get("items") as Y.Array<Y.Map<unknown>> | undefined)?.map(readItem) ?? [],
        layers: layers[i],
        rect,
        template: template(ys[i].get("template") as string | undefined),
      };
    });
  }

  /** Derives a page's strokes into the cache (if it isn't there) and marks it used. */
  private loadPage(y: Y.Map<unknown>) {
    if (this.pageCache.get(y)) return this.pageCache.touch(y);
    const map = new Map<YStroke, Stroke>();
    for (const m of (y.get("strokes") as Y.Array<YStroke>).toArray()) map.set(m, this.loose.get(m) ?? fromY(m));
    this.pageCache.set(y, map);
  }

  /** Makes sure page `i` has its strokes (the pen is about to touch it). */
  ensure(i: number) {
    const pg = this.pages[i];
    if (!pg || pg.loaded) return;
    this.loadPage(pg.y);
    this.sync();
    this.invalidate();
  }

  /** Loads near pages still waiting, within `budgetMs`; redraws if one of them is on screen. */
  private loadTick(budgetMs: number) {
    const q = this.loading;
    if (!q) return;
    let shown = false;
    const world = this.viewWorld();
    const done = q.step(budgetMs, (y) => {
      this.loadPage(y);
      const pg = this.pages.find((p) => p.y === y);
      if (pg && this.within(pg, world)) shown = true;
    });
    const rest = this.loading;
    this.sync();
    this.loading = done ? undefined : rest; // sync() queued from scratch; keep the queue in flight
    if (shown) this.invalidate();
    else if (!done) this.schedule();
  }

  /** How objects find their textures and bitmaps at the current zoom; `live` collects the texture keys used. */
  private objectDeps(live?: Set<string>) {
    const px = this.view.scale * (devicePixelRatio || 1);
    const bucket = zoomBucket(px, imageQuality());
    this.textures.quality = imageQuality();
    return {
      texture: (it: Item) => {
        const k = this.textures.ensure(it, bucket);
        if (k) live?.add(k);
        return k;
      },
      bitmap: (it: ImageItem) => bgBitmap({ kind: "image", asset: it.asset, ext: it.ext }, (it.w * px) / ((it.crop?.[2] ?? 1) || 1)),
    };
  }

  /** The selected objects, as they are in the note. */
  private selectedItems(): Item[] {
    const sel = this.sel;
    const pg = sel && this.pages[sel.page];
    if (!sel || !pg || !sel.items.length) return [];
    const want = new Set(sel.items);
    return pg.items.filter((it) => want.has(it.id));
  }

  /** Selected ink becomes one picture object (200 dpi, 300 at High quality); the picture is then selected. */
  async toImage(files: Map<string, Uint8Array>) {
    const sel = this.sel;
    if (!sel || !sel.ids.length || sel.items.length) return;
    const { page, ids } = sel;
    this.select(null);
    const id = await strokesToImage(this.doc, files, page, ids, defaultDeps, imageQuality() === "high" ? 300 : 200);
    this.select({ page, ids: [], items: [id] });
  }

  // ---- cropping --------------------------------------------------------------

  private cropTarget(): { page: number; item: ImageItem } | null {
    const c = this.cropping;
    const it = c && this.pages[c.page]?.items.find((x) => x.id === c.id);
    return c && it?.kind === "image" ? { page: c.page, item: it as ImageItem } : null;
  }

  /** Moves the cropped image's edges (page units inward); one undo step. */
  crop(edges: Edges) {
    const t = this.cropTarget();
    if (t) applyCrop(this.doc, t.page, t.item, edges);
  }

  /** Shows the whole image again; one undo step. */
  resetCrop() {
    const t = this.cropTarget();
    if (t?.item.crop) this.doc.updateItems(t.page, [{ id: t.item.id, patch: uncropped(t.item) }]);
  }

  /** Leaves cropping with the image selected. */
  endCrop() {
    const c = this.cropping;
    this.cropping = null;
    if (c) this.select({ page: c.page, ids: [], items: [c.id] });
    this.changed();
  }

  // ---- typing ----------------------------------------------------------------

  /** Asks the editor to end the session (it calls `endEdit` with its text). */
  onEditEnd?: () => void;

  /** The topmost text box or sticky under a page-local point (stickies first: they're on top). */
  private editableAt(page: number, x: number, y: number): Item | null {
    return this.itemAt(page, x, y, (it) => kindOf(it).editable);
  }

  /** The topmost shown object under a page-local point that passes `ok`. */
  private itemAt(page: number, x: number, y: number, ok: (it: Item) => boolean): Item | null {
    const items = this.pages[page]?.items ?? [];
    const layers = this.pages[page].layers;
    const rank = (it: Item) => (kindOf(it).onLayer ? layers.findIndex((l) => l.id === layerOf(it.layer, layers)) : layers.length);
    const shown = (it: Item) => ok(it) && (!kindOf(it).onLayer || !layers[rank(it)]?.hidden);
    // Top first: stickies, then higher layers, then later objects within a layer.
    const order = items.map((it, i) => ({ it, i })).sort((a, b) => rank(b.it) - rank(a.it) || b.i - a.i);
    return order.find(({ it }) => shown(it) && hitItem(it, x, y, shownSize(it)))?.it ?? null;
  }

  /** A text box holding `text`, at the view centre (a paste of plain text). */
  addTextBox(text: string) {
    const where = this.placement();
    const style = defaultTextStyle(this.color);
    const w = Math.min(DEFAULT_TEXT_WIDTH * 2, where.area[0] * 0.8);
    const [x, y] = where.at ?? [where.area[0] / 2, where.area[1] / 2];
    commitEdit(this.doc, where.page, { kind: "text", x, y, w, style, layer: where.layer }, text, style, canvasMeasure);
  }

  /** A new open sticky at the view centre, ready for typing. */
  addSticky(color: string) {
    const where = this.placement();
    const [x, y] = where.at ?? [where.area[0] / 2, where.area[1] / 2];
    const id = this.doc.addItem(where.page, newSticky(x, y, color, { ...defaultTextStyle("#1A1A1A") }));
    this.sync();
    this.startEdit(where.page, id);
  }

  /** Starts typing into an existing text box or sticky (a folded sticky opens first). */
  startEdit(page: number, id: string) {
    let it = this.pages[page]?.items.find((x) => x.id === id);
    if (!it || !kindOf(it).editable) return;
    if (it.kind === "sticky" && !(it as StickyItem).open) {
      toggleSticky(this.doc, page, id);
      it = this.pages[page].items.find((x) => x.id === id)!;
    }
    const t = it as Item & { text: string; style: TextStyle; color?: string };
    this.editing = { page, id, draft: null, kind: it.kind, text: t.text, style: t.style, box: { x: it.x, y: it.y, w: it.w, h: it.h, rot: it.rot }, color: t.color };
    this.excluded.add(id);
    this.invalidate();
  }

  private startDraft(page: number, draft: Draft) {
    const h = 1.3 * draft.style.size;
    this.editing = { page, id: null, draft, kind: "text", text: "", style: draft.style, box: { x: draft.x, y: draft.y, w: draft.w, h, rot: 0 } };
    this.changed();
  }

  /** Ends typing: the session's text and style go into the note as one undo step. */
  endEdit(text: string, style: TextStyle) {
    const ed = this.editing;
    if (!ed) return;
    this.editing = null;
    if (ed.id) this.excluded.delete(ed.id);
    const target = ed.id ? { id: ed.id } : ed.draft!;
    const changed = text !== ed.text || JSON.stringify(style) !== JSON.stringify(ed.style);
    if (changed || !ed.id) commitEdit(this.doc, ed.page, target, text, style, canvasMeasure);
    this.invalidate();
  }

  /**
   * Where a new object goes: the page under the screen point (canvas px; default the view centre,
   * else the current page), the page-local point, and the area it should fit in (the page, or the
   * visible area on an infinite canvas).
   */
  placement(sx?: number, sy?: number): { page: number; at: [number, number] | undefined; area: [number, number]; layer: string } {
    const w = this.rect.width || innerWidth;
    const h = this.rect.height || innerHeight;
    const [wx, wy] = toWorld(this.view, sx ?? w / 2, sy ?? h / 2);
    const hit = pageAt(this.pages.map((p) => p.rect), wx, wy);
    const page = hit >= 0 ? hit : this.currentPage();
    const r = this.pages[page].rect;
    const [ox, oy] = origin(r);
    const layer = this.layerFor(this.pages[page]).id;
    if (unbounded(this.setup)) return { page, at: [wx - ox, wy - oy], area: [w / this.view.scale, h / this.view.scale], layer };
    return { page, at: sx === undefined && hit < 0 ? undefined : [wx - ox, wy - oy], area: [r.w, r.h], layer };
  }

  /** The first page, fitted to the window's width (at most 125%), top just under the tab strip. */
  fitView(page = 0): View {
    const r = this.spreadRect(page);
    if (!r || unbounded(this.setup)) return IDENTITY;
    const w = this.rect.width || innerWidth;
    const scale = Math.min(1.25, Math.max(0.1, (w - 2 * FIT_X) / r.w));
    return { x: (w - r.w * scale) / 2 - r.x * scale, y: FIT_TOP - r.y * scale, scale, angle: 0 };
  }

  /** Scrolls page i (and the page beside it) to the top, keeping the zoom. */
  goToPage(i: number) {
    const r = this.spreadRect(i);
    if (!r || unbounded(this.setup)) return;
    const w = this.rect.width || innerWidth;
    const scale = this.view.scale;
    this.setView({ x: (w - r.w * scale) / 2 - r.x * scale, y: FIT_TOP - r.y * scale, scale, angle: 0 });
  }

  private derive = (m: YStroke): Stroke => {
    let s = this.derived.get(m);
    if (!s) this.derived.set(m, (s = fromY(m)));
    return s;
  };

  /** Pen, eraser and lasso go through here: the page they touch must have its strokes. */
  private pageUnder(wx: number, wy: number): number {
    const i = pageAt(this.pages.map((p) => p.rect), wx, wy);
    this.ensure(i);
    return i;
  }

  /** Any change to pages or strokes: local, undo/redo, or (later) remote. */
  private onPages = (events: Y.YEvent<Y.AbstractType<unknown>>[]) => {
    this.ovStale = true;
    for (const p of this.pages) if (p.loaded) this.pageCache.resize(p.y);
    // A restyled stroke (brush, colour, size) must be derived again.
    for (const ev of events) if (ev.target instanceof Y.Map) this.derived.delete(ev.target as YStroke);
    const old = this.pages;
    this.sync();
    this.refreshSelection();
    const ed = this.shapeEdit;
    if (ed) {
      const s = this.pages[ed.page]?.strokes.find((x) => x.id === ed.id);
      if (!s) this.editShape(null); // undone or erased
      else if (s.shape && !this.excluded.has(s.id)) ed.spec = s.shape; // undo of a handle drag
    }
    // Fast path: strokes appended at the end of one page's array, onto a layer nothing visible covers,
    // and the layout didn't move.
    const ev = events.length === 1 ? events[0] : null;
    const i = ev && ev.target instanceof Y.Array ? this.pages.findIndex((p) => p.y.get("strokes") === ev.target) : -1;
    const same =
      old.length === this.pages.length &&
      old.every((p, k) => p.y === this.pages[k].y && p.rect.y === this.pages[k].rect.y && p.rect.h === this.pages[k].rect.h);
    if (i >= 0 && same && !this.layerDirty && !this.viewStale) {
      const delta = ev!.changes.delta;
      const ins = delta.at(-1)?.insert;
      const len = (ev!.target as Y.Array<YStroke>).length;
      const pure = Array.isArray(ins) && delta.every((d) => !d.delete) && (delta.length === 1 || (delta.length === 2 && delta[0].retain === len - ins.length));
      const pg = this.pages[i];
      const added = pure ? (ins as YStroke[]).map(this.derive) : [];
      if (added.length && added.every((s) => canAppend(pg.layers, layerOf(s.layer, pg.layers), pg.strokes))) {
        for (const s of added) this.renderer.append(this.item(s, pg));
        this.schedule();
        this.changed();
        return;
      }
    }
    // Strokes changed in place (erase, undo, a lasso move, a remote edit): redraw just where.
    if (same && !this.layerDirty && !this.viewStale && !this.renderer.rebuilding && events.every((e) => e.path[1] === "strokes")) {
      let dirty: Rect | null = null;
      this.pages.forEach((pg, k) => (dirty = unionRect(dirty, strokeDiff(old[k].strokes, pg.strokes, origin(pg.rect)))));
      if (dirty) {
        const { groups, top } = this.drawList(dirty);
        this.renderer.redrawRect(dirty, this.pageDraws(), groups, top);
        this.selDirty = true;
      }
      this.schedule();
      this.changed();
      return;
    }
    this.invalidate();
  };

  private onSetup = () => {
    this.ovStale = true;
    this.sync();
    this.invalidate();
  };

  private offBg: () => void;

  private makeRenderer(canvas: HTMLCanvasElement): Renderer {
    const r = new Renderer(gpuFor(canvas));
    r.onReset = this.onRestore;
    r.onFail = () => this.onGpuFail?.();
    r.lod = true; // exports make their own renderer and stay at full detail
    r.onAsset = () => this.invalidate(); // an image tip or grain arrived
    if (this.dark) r.setDark(...this.dark);
    return r;
  }

  private listen(c: HTMLCanvasElement, on: boolean) {
    const opts = { passive: false } as const;
    const f = (on ? c.addEventListener : c.removeEventListener).bind(c) as (t: string, h: (e: never) => void, o?: AddEventListenerOptions) => void;
    f("pointerdown", this.onDown, opts);
    f("pointermove", this.onMove, opts);
    f("pointerup", this.onUp, opts);
    f("pointercancel", this.onCancel, opts);
    f("pointerleave", this.onLeave);
    f("wheel", this.onWheel, opts);
    f("contextmenu", prevent);
  }

  /** The renderer can't go on (a lost WebGPU device that didn't come back): give the engine a new canvas. */
  onGpuFail?: () => void;

  /**
   * Moves drawing to a fresh canvas with the backend `gpuFor` picks now (the Renderer setting
   * changed, or WebGPU failed). A canvas keeps its first context type, so it can't switch in place.
   */
  setCanvas(next: HTMLCanvasElement) {
    const overview = this.renderer.overview;
    this.listen(this.canvas, false);
    this.ro.unobserve(this.canvas);
    this.renderer.destroy();
    this.canvas = next;
    this.renderer = this.makeRenderer(next);
    this.renderer.overview = overview;
    this.textures.retarget(this.renderer);
    this.ro.observe(next);
    this.listen(next, true);
    this.selDirty = true;
    this.resize();
    this.changed();
  }

  destroy() {
    this.offBg();
    this.ro.disconnect();
    cancelAnimationFrame(this.frame);
    clearTimeout(this.settle);
    clearInterval(this.tickTimer);
    clearTimeout(this.blockTimer);
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener("keyup", this.onKey);
    this.renderer.destroy(); // frees the GPU context now, not at GC
  }

  get state(): EngineState {
    return {
      tool: this.tool,
      color: this.color,
      size: this.size,
      opacity: this.opacity,
      pressure: this.pressure,
      canUndo: this.doc.undo.canUndo(),
      canRedo: this.doc.undo.canRedo(),
      view: this.view,
      drawing: !!(this.active || this.erasing),
      strokes: this.pages.reduce((n, p) => n + ((p.y.get("strokes") as Y.Array<YStroke> | undefined)?.length ?? 0), 0),
      desynchronized: this.renderer.desynchronized,
      page: this.currentPage(),
      fitted: Math.abs(this.view.scale - (unbounded(this.setup) ? 1 : this.fitView().scale)) < 0.005 && this.view.angle === 0,
      pages: this.pages.length,
      setup: this.setup,
      layers: this.page?.layers ?? [],
      activeLayer: this.page ? this.layerFor(this.page).id : "base",
      blocked: this.blocked,
      scrub: this.scrub,
      shape: this.shapeEdit,
      editing: this.editing,
      cropping: this.cropTarget(),
      lasso: this.lassoing ? this.lassoing.screen : null,
      lassoHits: this.lassoing?.hits ?? null,
      selection: this.sel,
      selectedItems: this.selectedItems(),
    };
  }

  /** The layer new strokes go on, on a given page. */
  layerFor(pg: PageView): Layer {
    return pg.layers.find((l) => l.id === this.activeLayer) ?? pg.layers[pg.layers.length - 1];
  }

  /** Whether a stroke on this page can be erased or selected (its layer isn't locked). */
  private editable(pg: PageView, s: { layer?: string }): boolean {
    const id = layerOf(s.layer, pg.layers);
    return !pg.layers.find((l) => l.id === id)?.locked;
  }

  /** An object the lasso may take: stickies always; others on a shown, unlocked layer. */
  private pickable(pg: PageView, it: Item): boolean {
    if (!kindOf(it).onLayer) return true;
    const l = pg.layers.find((q) => q.id === layerOf(it.layer, pg.layers));
    return !l?.locked && !l?.hidden;
  }

  set(patch: Partial<Pick<InkEngine, "tool" | "brush" | "color" | "size" | "opacity" | "pressure" | "penButton" | "maxFps" | "overview" | "activeLayer" | "fingerMode" | "fingerHold" | "penGrace" | "holdMs" | "shapesEditable">>) {
    Object.assign(this, patch);
    if (patch.opacity !== undefined) this.opacity = Math.min(1, Math.max(0.05, patch.opacity));
    if (patch.pressure) this.curve = compile(patch.pressure);
    this.changed();
  }

  undo() {
    if (this.active || this.erasing) return;
    this.doc.undo.undo();
  }

  redo() {
    if (this.active || this.erasing) return;
    this.doc.undo.redo();
  }

  /** Paged notes: fit the current page's width. Infinite canvas: back to 100% and upright, centre fixed. */
  resetView() {
    if (!unbounded(this.setup)) {
      const i = this.currentPage();
      const fit = this.fitView(i);
      const [, cy] = toWorld(this.view, 0, (this.rect.height || innerHeight) / 2);
      const r = this.pages[i].rect;
      // Keep the same part of the page at mid-screen, at the fitted zoom.
      return this.setView({ ...fit, y: (this.rect.height || innerHeight) / 2 - Math.max(r.y, Math.min(cy, r.y + r.h)) * fit.scale });
    }
    const cx = this.rect.width / 2;
    const cy = this.rect.height / 2;
    const v = rotateAt(this.view, cx, cy, -this.view.angle);
    this.setView(zoomAt(v, cx, cy, 1 / v.scale));
  }

  /** Moves are drawn by resampling the cached layer; a sharp rebuild follows once the view rests. */
  setView(v: View) {
    this.view = v;
    this.renderer.cancelRebuild(); // a new one starts once the view rests
    this.renderer.setView(v);
    if (this.doc && !unbounded(this.setup) && this.nearChanged()) {
      this.sync(); // pages that came near start loading; far ones may be dropped
    }
    this.viewStale = true;
    clearTimeout(this.settle);
    this.settle = window.setTimeout(() => {
      this.layerDirty = true;
      this.schedule();
    }, SETTLE_MS);
    this.schedule();
    this.changed();
  }

  // ---- rendering -------------------------------------------------------

  private invalidate() {
    this.flipCache = new WeakMap();
    this.layerDirty = true;
    this.schedule();
    this.changed();
  }

  private schedule() {
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  }

  /** Animation frames honour the frame rate cap; pen ink presents from its events, uncapped. */
  private tick = (t: number) => {
    if (!frameDue(t, this.lastFrame, this.maxFps)) {
      this.frame = requestAnimationFrame(this.tick);
      return;
    }
    this.lastFrame = t;
    this.render();
  };

  private item(s: Stroke, pg: PageView): DrawItem {
    return { ...s, off: origin(pg.rect), clip: pg.rect, flip: this.flipOf(pg) };
  }

  /** Dark theme with "Adjust for dark theme" on (set by the app; see setDarkPages). */
  private darkPages = false;
  private flipCache = new WeakMap<PageView, boolean>();

  /** A page shows flipped when dark pages are on, the paper is "None", and it has no PDF or picture under it. */
  private flipOf(pg: PageView): boolean {
    if (!this.darkPages) return false;
    let f = this.flipCache.get(pg);
    if (f === undefined) this.flipCache.set(pg, (f = isFlippable(this.setup.color, this.setup.texture) && !readBg(pg.y)));
    return f;
  }

  /** Dark pages on or off, with the theme's paper and desk colours; redraws everything. */
  setDarkPages(on: boolean, paper: string, desk: string) {
    this.darkPages = on;
    this.flipCache = new WeakMap();
    this.dark = [paper, desk];
    this.renderer.setDark(paper, desk);
    this.invalidate();
  }

  private visible(pg: PageView): boolean {
    if (unbounded(this.setup)) return true;
    const r = pg.rect;
    const [x0, y0, x1, y1] = screenBounds(this.view, [r.x, r.y, r.x + r.w, r.y + r.h]);
    return x1 >= 0 && y1 >= 0 && x0 <= (this.rect.width || innerWidth) && y0 <= (this.rect.height || innerHeight);
  }

  /**
   * One group per visible layer of each visible page (so translucent layers composite as a whole),
   * each with its objects under its ink; stickies of every page go on top.
   */
  /** World rectangle the screen shows (its bounding box, when the view is rotated). */
  private viewWorld(): Rect {
    const w = this.rect.width || innerWidth, h = this.rect.height || innerHeight;
    const pts = [toWorld(this.view, 0, 0), toWorld(this.view, w, 0), toWorld(this.view, 0, h), toWorld(this.view, w, h)];
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const x = Math.min(...xs), y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }

  /**
   * One group per visible layer of each visible page (so translucent layers composite as a whole),
   * each with its objects under its ink; stickies of every page go on top. Only strokes touching
   * `world` (default: the screen) are listed.
   */
  private drawList(world: Rect = this.viewWorld()): { groups: { opacity: number; objects: ObjectDraw[]; items: DrawItem[] }[]; top: ObjectDraw[] } {
    const groups: { opacity: number; objects: ObjectDraw[]; items: DrawItem[] }[] = [];
    const top: ObjectDraw[] = [];
    const live = new Set<string>();
    const deps = this.objectDeps(live);
    for (const it of this.selectedItems()) if (it.kind !== "image") deps.texture(it); // keep the moving copy's texture
    for (const pg of this.pages) {
      if (!this.within(pg, world)) continue;
      const off = origin(pg.rect);
      const objs = pg.items.length ? objectDraws(pg.items, pg.layers, off, pg.rect, deps, this.excluded) : null;
      const byLayer = new Map<string, DrawItem[]>(pg.layers.map((l) => [l.id, []]));
      for (const s of pg.strokes) {
        if (this.excluded.has(s.id) || !intersects(world, s.bbox, off)) continue;
        byLayer.get(layerOf(s.layer, pg.layers))?.push(this.item(s, pg));
      }
      for (const l of pg.layers) {
        if (l.hidden) continue;
        const items = byLayer.get(l.id) ?? [];
        const objects = objs?.byLayer.get(l.id) ?? [];
        if (items.length || objects.length) groups.push({ opacity: l.opacity, objects, items });
      }
      if (objs) top.push(...objs.top);
    }
    this.textures.sweep(live);
    return { groups, top };
  }

  /** True if a page overlaps a world rectangle (always, on an infinite canvas). */
  private within(pg: PageView, world: Rect): boolean {
    return unbounded(this.setup) || intersects(world, [pg.rect.x, pg.rect.y, pg.rect.x + pg.rect.w, pg.rect.y + pg.rect.h], [0, 0]);
  }

  private pageDraws(world: Rect = this.viewWorld()): PageDraw[] {
    const u = unbounded(this.setup);
    bgCache.frame();
    const px = this.view.scale * (devicePixelRatio || 1);
    return this.pages
      .filter((pg) => this.within(pg, world))
      .map((pg) => {
        const bg = readBg(pg.y);
        const rotate = Number(pg.y.get("rotate")) || 0;
        const [ox, oy] = origin(pg.rect);
        return {
          rect: pg.rect,
          color: this.setup.color,
          flip: this.flipOf(pg),
          texture: this.setup.texture,
          template: pg.template,
          unbounded: u,
          bg: bg ? bgBitmap({ ...bg, rotate }, pg.rect.w * px) : null,
          marks: pageMarks(pg.y).map((m) => ({ color: m.color, quads: m.quads.map((v, k) => v + (k % 2 ? oy : ox)) })),
        };
      });
  }

  render() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    // The pen needs the layer under the current view now; otherwise big rebuilds are spread over frames.
    const urgent = this.viewStale && (this.active || this.erasing);
    if (this.layerDirty || urgent) {
      const { groups, top } = this.drawList();
      clearTimeout(this.settle);
      this.layerDirty = false;
      if (urgent || estimateCost(groups) < SYNC_COST) {
        this.renderer.rebuild(this.pageDraws(), groups, top);
        this.viewStale = false;
        this.selDirty = true;
      } else this.renderer.beginRebuild(this.pageDraws(), groups, top);
    }
    if (this.renderer.rebuilding) {
      if (this.renderer.stepRebuild(this.active ? 3 : 6)) {
        this.viewStale = false;
        this.selDirty = true;
      } else this.schedule();
    }
    if (!this.active && !this.erasing) this.loadTick(this.renderer.rebuilding ? 2 : 4);
    this.overviewTick();
    if (this.sel && this.selDirty) {
      const pg = this.pages[this.sel.page];
      const ids = new Set(this.sel.ids);
      const items = this.selectedItems();
      const objs = pg && items.length ? objectDraws(items, pg.layers, origin(pg.rect), pg.rect, this.objectDeps()) : null;
      const objects = objs ? [...pg!.layers.flatMap((l) => objs.byLayer.get(l.id) ?? []), ...objs.top] : [];
      this.renderer.drawSelection(pg ? pg.strokes.filter((x) => ids.has(x.id)).map((x) => this.item(x, pg)) : [], objects);
      this.selDirty = false;
    }
    this.presentedAt = performance.now();
    this.renderer.present(this.active ? [...this.overlay, this.active.shown] : this.overlay, this.selWorldXf());
    if (this.pendingInput >= 0) {
      this.latency.add(performance.now() - this.pendingInput);
      this.pendingInput = -1;
    }
  }

  /** Overview: refreshed in idle frames (no pen, no move, layer settled) after edits or moves. */
  private ovStale = true;
  private ovWindow: Rect | null = null;

  private overviewTick() {
    const r = this.renderer;
    if (!r.overview || this.active || this.erasing || this.viewStale || r.rebuilding) return;
    if (!r.overviewBusy) {
      const view = this.viewWorld();
      const w = this.ovWindow;
      // The window moved more than a screen since the last overview: centre a new one.
      const moved = !w || Math.abs(view.x + view.w / 2 - (w.x + w.w / 2)) > view.w || Math.abs(view.y + view.h / 2 - (w.y + w.h / 2)) > view.h || Math.abs(view.w - w.w) > view.w / 2;
      if (!this.ovStale && !moved) return;
      this.ovStale = false;
      this.ovWindow = view;
      const b = overviewBounds(this.contentBounds(), view);
      if (!b) return;
      const { groups, top } = this.drawList(b);
      r.refreshOverview(b, this.pageDraws(b), groups, top);
    }
    if (!r.stepOverview(4)) this.schedule();
  }

  /** World area with something to show: the page stack, or on an infinite canvas the ink. */
  private contentBounds(): Rect | null {
    if (!unbounded(this.setup)) {
      let r: Rect | null = null;
      for (const pg of this.pages) r = unionRect(r, pg.rect);
      return r;
    }
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const s of this.pages[0]?.strokes ?? []) {
      b[0] = Math.min(b[0], s.bbox[0]);
      b[1] = Math.min(b[1], s.bbox[1]);
      b[2] = Math.max(b[2], s.bbox[2]);
      b[3] = Math.max(b[3], s.bbox[3]);
    }
    return b[0] < b[2] ? { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] } : null;
  }

  private resize() {
    this.rect = this.canvas.getBoundingClientRect();
    this.renderer.resize(this.rect.width, this.rect.height, devicePixelRatio || 1);
    this.layerDirty = true;
    this.render();
  }

  /** The GPU came back after a loss (the renderer has already rebuilt its resources). */
  private onRestore = () => {
    this.layerDirty = true;
    this.render();
  };

  private changed = () => {
    this.onChange(this.state);
  };

  // ---- input -----------------------------------------------------------

  private local(e: PointerEvent | WheelEvent): Vec {
    return [e.clientX - this.rect.left, e.clientY - this.rect.top];
  }

  private onDown = (e: PointerEvent) => {
    e.preventDefault();
    const p = this.local(e);
    if (e.pointerType === "touch") {
      this.tracker.down(e.pointerId, p[0], p[1], e.timeStamp, e.width, e.height);
      if (this.tracker.isPalm(e.pointerId)) return; // a palm, or any touch while the pen is near: ignored for its whole life
      if (this.touches.size === 0) {
        this.touchView = this.view;
        this.touchAt = e.timeStamp;
      }
      if (!this.tickTimer) this.tickTimer = window.setInterval(() => this.tracker.tick(performance.now()), 50);
      this.touches.set(e.pointerId, p);
      if (this.touches.size === 2 && !this.erasing && this.active?.pointerType !== "pen") {
        this.active = null; // a finger stroke becomes a pinch: drop it
        this.panning = null;
        if (this.tracker.pinching) this.startGesture(); // a finger put back mid-pinch; a new pinch waits for travel
        this.changed();
        this.schedule();
        return;
      }
      if (this.touches.size > 1 || this.active || this.erasing || this.gesture) return;
      if (this.fingerMode === "navigate" || (this.fingerMode === "auto" && this.penSeen)) {
        if (this.touchSelection(e, p)) return;
        this.panning = { pointerId: e.pointerId, last: p, waiting: true }; // one finger pans once a pen is in play
        return;
      }
    } else if (e.pointerType === "pen") {
      if (!this.penSeen) this.onPenSeen?.();
      this.penSeen = true;
      this.tracker.pen(e.timeStamp);
      this.dropTouches(e.timeStamp); // a palm landed first: whatever it started yields to the pen
    }
    if (this.shapeEdit && e.pointerType !== "touch") this.editShape(null);
    if (this.sel && this.tool !== "lasso" && e.pointerType !== "touch") this.select(null);
    if (e.pointerType === "mouse" && (e.button === 1 || (e.button === 0 && this.space))) {
      this.canvas.setPointerCapture(e.pointerId);
      this.panning = { pointerId: e.pointerId, last: p };
      return;
    }
    // A pen touching down with its barrel button held reports button 2 (e.g. Android, Samsung S Pen).
    const barrelDown = e.pointerType === "pen" && e.button === 2;
    if ((e.button !== 0 && e.button !== 5 && !barrelDown) || this.active || this.erasing) return;
    if (this.allow && !this.allow(this.tool)) {
      this.canvas.setPointerCapture(e.pointerId);
      this.panning = { pointerId: e.pointerId, last: p }; // a tool this person may not use: the pen pans instead
      return;
    }
    if (this.cropping && e.button === 0) {
      this.endCrop(); // a tap outside the crop handles finishes cropping
      return;
    }
    if (this.editing && e.button === 0) {
      this.onEditEnd?.(); // a tap outside the editor ends typing (the editor commits)
      return;
    }
    if (this.tool !== "textbox") {
      const [wx, wy] = toWorld(this.view, ...p);
      const page = this.pageUnder(wx, wy);
      const [ox, oy] = page >= 0 ? origin(this.pages[page].rect) : [0, 0];
      const hit = page >= 0 ? this.pages[page].items.findLast((it) => it.kind === "sticky" && stickyHit(it as StickyItem, wx - ox, wy - oy)) : undefined;
      this.stickyTap = hit ? { pointerId: e.pointerId, page, id: hit.id, x: p[0], y: p[1], t: e.timeStamp } : null;
    }
    if (this.tool === "textbox" && e.button === 0) {
      const [wx, wy] = toWorld(this.view, ...p);
      const page = this.pageUnder(wx, wy);
      if (page < 0) return;
      const [ox, oy] = origin(this.pages[page].rect);
      const at: [number, number] = [wx - ox, wy - oy];
      const hit = this.editableAt(page, ...at);
      if (hit) return void this.startEdit(page, hit.id);
      this.canvas.setPointerCapture(e.pointerId);
      this.boxing = { pointerId: e.pointerId, start: p, page, at };
      return;
    }
    if (this.tool === "text" && e.button === 0) {
      this.canvas.setPointerCapture(e.pointerId);
      this.panning = { pointerId: e.pointerId, last: p };
      return;
    }
    this.canvas.setPointerCapture(e.pointerId);
    // Eraser tool, the pen's eraser end (button 5 / buttons 32), or the barrel button held.
    // The pen's own erasers follow the penButton option at a fixed screen size; an eraser brush
    // brings its own mode and size.
    const eraserEnd = e.button === 5 || (e.buttons & 32) !== 0;
    // On Android the S Pen's side button arrives as the eraser tool (see MainActivity.kt).
    const end = eraserEnd && !this.eraserIsButton;
    const barrel = !end && e.pointerType === "pen" && ((e.buttons & 2) !== 0 || barrelDown || eraserEnd);
    if (barrel && this.penButton === "lasso" && this.tool !== "lasso") this.tool = "lasso";
    const pen = end || (barrel && (this.penButton === "erase-cut" || this.penButton === "erase-whole"));
    if (this.tool === "laser" && !pen) {
      const [wx, wy] = toWorld(this.view, ...p);
      const page = pageAt(this.pages.map((pg) => pg.rect), wx, wy);
      if (page < 0) {
        this.panning = { pointerId: e.pointerId, last: p }; // between pages: drag the stack, as a pen does
        return;
      }
      const [ox, oy] = origin(this.pages[page].rect);
      this.lasering = e.pointerId;
      this.laser.down(page, wx - ox, wy - oy, e.timeStamp);
      this.liveAt = -Infinity; // collaborators see it start at once
      this.onLaser?.();
      return;
    }
    if (this.tool === "lasso" && !pen) {
      this.lassoDown(e, p);
      this.changed();
      return;
    }
    const hard = this.tool === "eraser" ? "stroke" : pen ? (this.penButton === "erase-whole" ? "stroke" : "partial") : null;
    const brushErase = hard ? null : (this.brush?.eraser ?? null);
    if (hard || brushErase) {
      this.doc.undo.stopCapturing(); // one gesture, one undo step
      this.erasing = { pointerId: e.pointerId, last: p, mode: hard ?? brushErase!, rad: brushErase ? this.size / 2 : null, cuts: new Map(), root: new Map() };
      this.eraseAlong(p);
    } else if (!this.begin(e)) {
      this.panning = { pointerId: e.pointerId, last: p }; // off the page: drag the stack instead
    }
    this.changed();
  };

  /**
   * The touches down turned out to be a palm: end what they started, and put the page back if they
   * only just landed (after a longer pan, jumping back would be the surprise).
   */
  private dropTouches(t: number) {
    if (!this.touches.size) return;
    this.tracker.rejectAll();
    const mine = (o: { pointerId: number } | null) => !!o && this.touches.has(o.pointerId);
    if (mine(this.active)) this.active = null;
    if (mine(this.panning)) this.panning = null;
    if (mine(this.lassoing)) this.lassoing = null;
    if (mine(this.boxing)) this.boxing = null;
    if (mine(this.stickyTap)) this.stickyTap = null;
    if (this.erasing && mine(this.erasing)) {
      this.commitCuts(this.erasing);
      this.erasing = null;
    }
    this.gesture = null;
    this.touches.clear();
    if (this.view !== this.touchView && t - this.touchAt < PALM_UNDO_MS) this.setView(this.touchView);
    this.changed();
    this.schedule();
  }

  private onLeave = (e: PointerEvent) => {
    if (e.pointerType === "pen") this.tracker.pen(e.timeStamp);
  };

  /** Starts a stroke on the page under the pointer; false over the gap between pages. */
  private begin(e: PointerEvent): boolean {
    const i = this.pageUnder(...toWorld(this.view, ...this.local(e)));
    if (i < 0) return false;
    const page = this.pages[i];
    const layer = this.layerFor(page);
    const why = beginAllowed(layer);
    if (why) {
      this.blocked = why;
      clearTimeout(this.blockTimer);
      this.blockTimer = window.setTimeout(() => {
        this.blocked = null;
        this.changed();
      }, 1500);
      return true; // the pen-down is spent: no stroke, no pan
    }
    const off = origin(page.rect);
    const def = this.tool === "redact" ? REDACTION_MARKER : (this.brush ?? LEGACY[this.tool as keyof typeof LEGACY]);
    const id = crypto.randomUUID();
    // The marker never draws thinner than its own floor: a hairline redaction hides nothing.
    const size = def.redact ? Math.max(this.size, def.size.min * 3) : this.size;
    const emitter = new StampEmitter(def, size, this.curve, id);
    const stroke: Stroke = {
      id,
      brush: "", // keyed when committed (useBrush)
      def,
      ribbon: emitter.ribbon,
      color: def.redact ? "#000000" : this.color,
      size,
      pressure: this.pressure,
      points: [],
      layer: layer.id,
      opacity: this.opacity < 1 && !def.redact ? this.opacity : undefined,
      stamps: emitter.stamps,
      count: 0,
      bbox: emitter.bbox,
      reach: Infinity, // set at pen-up; live ink is never thinned
    };
    const shown: DrawItem = { stamps: emitter.stamps, count: 0, bbox: emitter.bbox, color: stroke.color, def, ribbon: emitter.ribbon, off, clip: page.rect, opacity: stroke.opacity, flip: this.flipOf(page) };
    this.active = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      t0: e.timeStamp,
      filter: new OneEuro(),
      emitter,
      stroke,
      page,
      off,
      shown,
      still: holdDetector(3, this.holdMs),
      stillTimer: 0,
      last: [...this.local(e), e.timeStamp],
      tried: false,
      shape: null,
    };
    this.sample(this.active, e, true);
    this.watchHold(this.active);
    this.showActive(this.active, e);
    return true;
  }

  /** Smooth one event in screen space, convert to world, feed the stroke. */
  private sample(a: Active, e: PointerEvent, commit: boolean) {
    const [x, y] = this.local(e);
    const [sx, sy] = a.filter.filter(x, y, e.timeStamp);
    const [gx, gy] = toWorld(this.view, sx, sy);
    const wx = gx - a.off[0]; // page-local
    const wy = gy - a.off[1];
    const p = e.pointerType === "pen" ? e.pressure : 0.5;
    if (commit && e.pointerType === "pen") this.onPressure?.(p);
    // Rounded to float32 as stored, so the live stroke and a reload stamp identically.
    const f = Math.fround;
    const pt = [f(wx), f(wy), f(p), f(e.tiltX), f(e.tiltY), f(e.timeStamp - a.t0)] as const;
    a.emitter.add(...pt);
    if (commit) a.stroke.points.push(...pt);
  }

  /**
   * Show the live stroke as far as the pen has really gone. Predicted events were drawn ahead once,
   * but on a 120 Hz tablet they overshot the tip and flickered back on every turn of a letter.
   */
  private showActive(a: Active, _e: PointerEvent) {
    const src = a.emitter;
    a.shown.stamps = src.stamps;
    a.shown.count = src.count;
    a.shown.bbox = src.bbox;
  }

  private onMove = (e: PointerEvent) => {
    if (this.onLive) queueMicrotask(() => this.emitLive(e));
    if (e.pointerType === "pen") {
      this.tracker.pen(e.timeStamp);
      this.dropTouches(e.timeStamp); // the pen came into range over a resting palm
    } else if (e.pointerType === "touch" && this.touches.has(e.pointerId)) {
      const lp = this.local(e);
      this.touches.set(e.pointerId, lp);
      this.tracker.move(e.pointerId, lp[0], lp[1], e.timeStamp, e.width, e.height);
      if (this.tracker.isPalm(e.pointerId)) return this.dropTouches(e.timeStamp); // it grew into a palm
      if (this.scrub !== null) return; // a scrub owns the fingers: no pinch
      if (this.gesture) {
        const [ia, ib] = this.gesture.ids;
        const sa = this.touches.get(ia);
        const sb = this.touches.get(ib);
        if (sa && sb) this.setView(pinch(this.gesture.wa, this.gesture.wb, sa, sb, true));
        return;
      }
    }
    if (this.panning?.pointerId === e.pointerId) {
      const p = this.local(e);
      if (this.panning.waiting) {
        if (Math.hypot(p[0] - this.panning.last[0], p[1] - this.panning.last[1]) < NAV_SLOP) return;
        this.panning = { pointerId: e.pointerId, last: p }; // from here, so the page doesn't jump
        return;
      }
      this.setView(pan(this.view, p[0] - this.panning.last[0], p[1] - this.panning.last[1]));
      this.panning.last = p;
      return;
    }
    if (this.erasing?.pointerId === e.pointerId) {
      for (const ce of coalesced(e)) this.eraseAlong(this.local(ce));
      return;
    }
    if (this.lasering === e.pointerId) {
      const m = this.laser.current();
      if (m) {
        const [ox, oy] = origin(this.pages[m.page]?.rect ?? { x: 0, y: 0, w: 0, h: 0 });
        for (const ce of coalesced(e)) {
          const [wx, wy] = toWorld(this.view, ...this.local(ce));
          this.laser.move(wx - ox, wy - oy, ce.timeStamp);
        }
        this.onLaser?.();
      }
      return;
    }
    if (this.lassoing?.pointerId === e.pointerId) {
      const l = this.lassoing;
      const [ox, oy] = origin(l.page.rect);
      for (const ce of coalesced(e)) {
        const q = this.local(ce);
        const [wx, wy] = toWorld(this.view, ...q);
        l.pts.push(wx - ox, wy - oy);
        l.screen.push(q);
      }
      // What the loop holds so far, outlined while drawing (rechecked at most every 50 ms).
      if (!l.at || e.timeStamp - l.at > 50) {
        l.at = e.timeStamp;
        l.hits = this.lassoOutline(l.page, l.pts);
      }
      this.changed();
      return;
    }
    if (this.selDrag?.pointerId === e.pointerId) {
      this.dragSelection(this.local(e), e.shiftKey);
      return;
    }
    const a = this.active;
    if (a?.pointerId !== e.pointerId) return;
    if (a.shape) {
      this.adjustShape(a, e);
    } else {
      for (const ce of coalesced(e)) this.sample(a, ce, true);
      this.showActive(a, e);
      a.last = [...this.local(e), e.timeStamp];
      if (a.still.feed(...a.last)) this.trySnap(a);
      else this.watchHold(a);
    }
    if (this.pendingInput < 0) this.pendingInput = e.timeStamp;
    // A desynchronized canvas can present straight from the event handler, skipping a frame of compositor wait.
    // Not for every event: a 480 Hz pen would queue more full-canvas presents than the GPU clears, and the ink falls behind.
    if (this.renderer.desynchronized && performance.now() - this.presentedAt >= PRESENT_MS) this.render();
    else this.schedule();
  };

  private onUp = (e: PointerEvent) => {
    if (this.onLive) {
      this.liveAt = -Infinity; // the stroke ends: say so at once
      queueMicrotask(() => this.emitLive(e));
    }
    this.touchUp(e);
    this.touches.delete(e.pointerId);
    if (this.gesture && !this.gesture.ids.every((id) => this.touches.has(id))) this.gesture = null;
    if (this.panning?.pointerId === e.pointerId) this.panning = null;
    if (this.lasering === e.pointerId) {
      this.lasering = null;
      this.laser.up(e.timeStamp);
      this.onLaser?.();
      return;
    }
    const tap = this.stickyTap;
    if (tap?.pointerId === e.pointerId) {
      this.stickyTap = null;
      const [x, y] = this.local(e);
      if (isStickyTap(tap, { x, y, t: e.timeStamp })) {
        // The tap was for the sticky: whatever the pointer began (a dot, a lasso) is dropped.
        if (this.active?.pointerId === e.pointerId) this.active = null;
        if (this.lassoing?.pointerId === e.pointerId) this.lassoing = null;
        if (this.erasing?.pointerId === e.pointerId) this.erasing = null;
        toggleSticky(this.doc, tap.page, tap.id);
        this.invalidate();
        return;
      }
    }
    if (this.boxing?.pointerId === e.pointerId) {
      const b = this.boxing;
      this.boxing = null;
      const dx = (this.local(e)[0] - b.start[0]) / this.view.scale;
      const w = Math.abs(dx) > 10 / this.view.scale ? Math.abs(dx) : DEFAULT_TEXT_WIDTH;
      const left = dx < 0 && w !== DEFAULT_TEXT_WIDTH ? b.at[0] + dx : b.at[0];
      const style = defaultTextStyle(this.color);
      this.startDraft(b.page, { kind: "text", x: left + w / 2, y: b.at[1], w, style, layer: this.layerFor(this.pages[b.page]).id });
      return;
    }
    if (this.erasing?.pointerId === e.pointerId) {
      this.commitCuts(this.erasing);
      this.erasing = null;
      this.changed();
      return;
    }
    if (this.lassoing?.pointerId === e.pointerId) {
      this.finishLasso();
      return;
    }
    if (this.selDrag?.pointerId === e.pointerId) {
      this.selDrag = null;
      this.commitSelection();
      return;
    }
    const a = this.active;
    if (a?.pointerId !== e.pointerId) return;
    this.active = null;
    // Drop predicted tail; pointerup itself carries pressure 0, so it is not sampled.
    clearTimeout(a.stillTimer);
    const s = a.stroke;
    if (a.shape && this.shapesEditable) s.shape = a.shape.spec;
    a.emitter.finish(); // lag tail and taper-out
    s.stamps = a.emitter.stamps;
    s.count = a.emitter.count;
    s.bbox = a.emitter.bbox;
    s.reach = stampReach(s.stamps, s.count);
    this.doc.undo.stopCapturing();
    const target = a.page.y.get("strokes") as Y.Array<YStroke>;
    this.doc.ydoc.transact(() => {
      s.brush = useBrush(this.doc.ydoc, s.def);
      const m = toY(s);
      this.derived.set(m, s); // already stamped: don't derive again
      target.push([m]);
    }, LOCAL); // onPages appends it to the layer
    const page = this.pages.findIndex((p) => p.y === a.page.y);
    if (a.shape) this.shapeEdit = { page, id: s.id, spec: a.shape.spec };
    this.render();
    this.changed();
    this.onInk?.(page, s.id);
  };

  // ---- lasso and selection ---------------------------------------------------

  private lassoDown(e: PointerEvent, p: Vec) {
    const sel = this.sel;
    if (sel) {
      const pg = this.pages[sel.page];
      const h = pg ? handleAt(sel.box, sel.xf, this.view, p[0], p[1], origin(pg.rect)) : null;
      if (h) {
        this.selDrag = { pointerId: e.pointerId, handle: h, start: toWorld(this.view, ...p), xf0: sel.xf };
        return;
      }
      this.select(null);
    }
    const [wx, wy] = toWorld(this.view, ...p);
    const i = this.pageUnder(wx, wy);
    if (i < 0) {
      this.panning = { pointerId: e.pointerId, last: p };
      return;
    }
    const pg = this.pages[i];
    const [ox, oy] = origin(pg.rect);
    this.lassoing = { pointerId: e.pointerId, page: pg, pts: [wx - ox, wy - oy], screen: [p] };
  }

  private finishLasso() {
    const l = this.lassoing!;
    this.lassoing = null;
    const i = this.pages.findIndex((q) => q.y === l.page.y);
    const pg = this.pages[i];
    if (!pg) return this.changed();
    let len = 0;
    for (let k = 1; k < l.screen.length; k++) len += Math.hypot(l.screen[k][0] - l.screen[k - 1][0], l.screen[k][1] - l.screen[k - 1][1]);
    if (len < 8) {
      // A tap: bring back a shape's handles.
      const [x, y] = l.pts;
      const hit = [...pg.strokes].reverse().find((x2) => x2.shape && this.editable(pg, x2) && hitStroke(x2, x, y, 6 / this.view.scale));
      if (hit && this.shapesEditable) this.editShape({ page: i, id: hit.id, spec: hit.shape! });
      else {
        // A tap on an object selects it.
        const obj = this.itemAt(i, x, y, (it) => this.pickable(pg, it));
        if (obj) return this.select({ page: i, ids: [], items: [obj.id] });
      }
      return this.changed();
    }
    const { ids, items } = this.lassoPicks(pg, l.pts);
    this.select(ids.length || items.length ? { page: i, ids, items } : null);
  }

  private lassoPicks(pg: PageView, pts: number[]) {
    const placed = pg.items.filter((it) => this.pickable(pg, it)).map((it) => ({ id: it.id, x: it.x, y: it.y, rot: it.rot, ...wh(shownSize(it)) }));
    const ids = lassoPick(pts, pg.strokes.filter((x2) => this.editable(pg, x2)));
    const items = lassoPickItems(pts, placed);
    return { ids, items, placed };
  }

  /** Screen outlines of what a lasso holds: each stroke's path (thinned) and each object's corners. */
  private lassoOutline(pg: PageView, pts: number[]): [number, number][][] {
    if (pts.length < 6) return [];
    const { ids, items, placed } = this.lassoPicks(pg, pts);
    const [ox, oy] = origin(pg.rect);
    const at = (x: number, y: number) => toScreen(this.view, x + ox, y + oy) as [number, number];
    const want = new Set(ids);
    const out: [number, number][][] = [];
    for (const st of pg.strokes) {
      if (!want.has(st.id)) continue;
      const n = Math.floor(st.points.length / POINT_STRIDE);
      const step = Math.max(1, Math.floor(n / 64));
      const line: [number, number][] = [];
      for (let k = 0; k < n; k += step) line.push(at(st.points[k * POINT_STRIDE], st.points[k * POINT_STRIDE + 1]));
      if (n > 1 && (n - 1) % step) line.push(at(st.points[(n - 1) * POINT_STRIDE], st.points[(n - 1) * POINT_STRIDE + 1]));
      out.push(line);
    }
    for (const it of placed) if (items.includes(it.id)) {
      const c = cornersOf(it).map(([x, y]) => at(x, y));
      out.push([...c, c[0]]);
    }
    return out;
  }

  /** Selects strokes on a page (or clears the selection). Selected strokes leave the layer and draw from their own picture. */
  select(next: { page: number; ids: string[]; items?: string[] } | null) {
    if (this.sel) for (const id of [...this.sel.ids, ...this.sel.items]) this.excluded.delete(id);
    this.sel = null;
    const pg = next && this.pages[next.page];
    const want = new Set([...(next?.ids ?? []), ...(next?.items ?? [])]);
    const strokes = pg ? pg.strokes.filter((x) => want.has(x.id)) : [];
    const items = pg ? pg.items.filter((x) => want.has(x.id)) : [];
    if (strokes.length || items.length) {
      this.sel = { page: next!.page, ids: strokes.map((x) => x.id), items: items.map((x) => x.id), box: boxOf(strokes, items), xf: IDENT };
      for (const id of [...this.sel.ids, ...this.sel.items]) this.excluded.add(id);
      this.selDirty = true;
    }
    this.invalidate();
  }

  /** After any document change: drop selected strokes that are gone, and refit the box. */
  private refreshSelection() {
    const sel = this.sel;
    if (!sel || this.selDrag) return;
    const pg = this.pages[sel.page];
    const want = new Set([...sel.ids, ...sel.items]);
    const have = pg ? pg.strokes.filter((x) => want.has(x.id)) : [];
    const objs = pg ? pg.items.filter((x) => want.has(x.id)) : [];
    if (!have.length && !objs.length) {
      for (const id of want) this.excluded.delete(id);
      this.sel = null;
      return;
    }
    sel.ids = have.map((x) => x.id);
    sel.items = objs.map((x) => x.id);
    sel.box = boxOf(have, objs);
    this.selDirty = true;
  }

  /** The selection's drag transform in world space, for the renderer; null when nothing is selected. */
  private selWorldXf(): Affine | null {
    const sel = this.sel;
    const pg = sel && this.pages[sel.page];
    if (!sel || !pg) return null;
    const [ox, oy] = origin(pg.rect);
    return compose(translate(ox, oy), compose(sel.xf, translate(-ox, -oy)));
  }

  private dragSelection(q: Vec, shift: boolean) {
    const d = this.selDrag!;
    const sel = this.sel!;
    const pg = this.pages[sel.page];
    if (!pg) return;
    const [ox, oy] = origin(pg.rect);
    const [wx, wy] = toWorld(this.view, ...q);
    const p: Vec = [wx - ox, wy - oy];
    const s0: Vec = [d.start[0] - ox, d.start[1] - oy];
    const b = sel.box;
    if (d.handle === "move") {
      sel.xf = compose(translate(p[0] - s0[0], p[1] - s0[1]), d.xf0);
    } else if (d.handle === "rotate") {
      const c = apply(d.xf0, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
      let a = Math.atan2(p[1] - c[1], p[0] - c[0]) - Math.atan2(s0[1] - c[1], s0[0] - c[0]);
      if (shift) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
      sel.xf = compose(rotateAbout(c[0], c[1], a), d.xf0);
    } else {
      // Scale about the opposite corner, in the box's own (possibly rotated) frame.
      const opp: Vec = { nw: [b.x1, b.y1], ne: [b.x0, b.y1], se: [b.x0, b.y0], sw: [b.x1, b.y0] }[d.handle] as Vec;
      const inv = invert(d.xf0);
      const pl = apply(inv, p[0], p[1]);
      const sl = apply(inv, s0[0], s0[1]);
      let sx: number, sy: number;
      if (shift) {
        sx = (pl[0] - opp[0]) / (sl[0] - opp[0] || 1e-6);
        sy = (pl[1] - opp[1]) / (sl[1] - opp[1] || 1e-6);
      } else sx = sy = Math.hypot(pl[0] - opp[0], pl[1] - opp[1]) / (Math.hypot(sl[0] - opp[0], sl[1] - opp[1]) || 1e-6);
      sel.xf = compose(d.xf0, scaleAbout(opp[0], opp[1], Math.max(0.02, sx), Math.max(0.02, sy)));
    }
    this.schedule();
    this.changed();
  }

  /** Writes the dragged transform into the strokes (one undo step); onto another page if the box centre moved there. */
  private commitSelection() {
    const sel = this.sel;
    if (!sel || sel.xf.every((v, i) => Math.abs(v - IDENT[i]) < 1e-6)) return this.changed();
    const pg = this.pages[sel.page];
    const xf = sel.xf;
    const k = uniformScale(xf);
    const uniform = Math.abs(Math.hypot(xf[0], xf[1]) - Math.hypot(xf[3], xf[4])) < 1e-4;
    const want = new Set(sel.ids);
    const edits = pg.strokes
      .filter((x) => want.has(x.id))
      .map((x) => ({ id: x.id, points: applyPoints(xf, x.points), size: x.size * k, shape: x.shape ? (uniform ? transformShape(x.shape, xf) : null) : undefined }));
    const off = origin(pg.rect);
    const b = sel.box;
    const [cx, cy] = apply(xf, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2);
    const to = this.pageUnder(cx + off[0], cy + off[1]);
    const ids = sel.ids;
    const items = sel.items;
    const objEdits = itemEdits(this.selectedItems(), xf);
    const from = sel.page;
    this.select(null);
    this.doc.group(() => {
      if (edits.length) this.doc.rewriteStrokes(from, edits);
      if (objEdits.length) this.doc.updateItems(from, objEdits);
      if (to >= 0 && to !== from) {
        const o2 = origin(this.pages[to].rect);
        this.doc.rehome(from, to, [...ids, ...items], off[0] - o2[0], off[1] - o2[1]);
      }
    });
    this.select({ page: to >= 0 ? to : from, ids, items });
  }

  /** Acts on the selection from its action bar. */
  selectionAction(a: SelectionAction) {
    const sel = this.sel;
    if (!sel) return;
    const { page, ids, items } = sel;
    const objs = this.selectedItems();
    switch (a.kind) {
      case "color":
        this.doc.group(() => {
          if (ids.length) this.doc.restyle(page, ids, { color: a.color });
          // Text colour; a sticky keeps its paper (one of four), its text takes the colour.
          const recolor = objs.flatMap((it) => (it.kind === "text" || it.kind === "sticky" ? [{ id: it.id, patch: { style: { ...(it as TextItem).style, color: a.color } } as Partial<Item> }] : []));
          if (recolor.length) this.doc.updateItems(page, recolor);
        });
        break;
      case "brush":
        if (ids.length) this.doc.group(() => this.doc.restyle(page, ids, { brush: useBrush(this.doc.ydoc, a.def) }));
        break;
      case "duplicate": {
        let copies: string[] = [];
        let objCopies: string[] = [];
        this.doc.group(() => {
          if (ids.length) copies = this.doc.duplicateStrokes(page, ids, 16, 16);
          if (items.length) objCopies = this.doc.duplicateItems(page, items, 16, 16);
        });
        this.select({ page, ids: copies, items: objCopies });
        break;
      }
      case "delete":
        this.select(null);
        this.doc.group(() => {
          if (ids.length) this.doc.deleteStrokes(page, ids);
          if (items.length) this.doc.deleteItems(page, items);
        });
        break;
      case "layer":
        this.doc.group(() => {
          if (ids.length) this.doc.moveToLayer(page, ids, a.layer);
          if (items.length) this.doc.itemsToLayer(page, items, a.layer);
        });
        this.select({ page, ids, items });
        break;
      case "crop":
        if (!ids.length && items.length === 1 && objs[0]?.kind === "image") {
          this.select(null);
          this.cropping = { page, id: items[0] };
          this.changed();
        }
        break;
      case "editText":
        if (!ids.length && items.length === 1) {
          this.select(null);
          this.startEdit(page, items[0]);
        }
        break;
    }
  }

  /** Page origin in world units, for overlays. */
  pageOrigin(i: number): [number, number] | null {
    const pg = this.pages[i];
    return pg ? origin(pg.rect) : null;
  }

  // ---- shapes ------------------------------------------------------------

  /** (Re)arm the hold timer: pens may send no events at all while resting. */
  private watchHold(a: Active) {
    if (!this.holdMs || a.tried) return;
    clearTimeout(a.stillTimer);
    a.stillTimer = window.setTimeout(() => {
      if (this.active === a && !a.shape && a.still.feed(a.last[0], a.last[1], a.last[2] + this.holdMs)) this.trySnap(a);
    }, this.holdMs);
  }

  private trySnap(a: Active) {
    if (a.tried || !this.holdMs) return;
    a.tried = true; // one try per stroke: a scribble that fits nothing stays ink
    const spec = recognize(a.stroke.points);
    if (!spec) return;
    const pr: number[] = [];
    for (let i = 2; i < a.stroke.points.length; i += POINT_STRIDE) pr.push(a.stroke.points[i]);
    pr.sort((x, y) => x - y);
    const [gx, gy] = toWorld(this.view, a.last[0], a.last[1]);
    a.shape = { base: spec, spec, grab: [gx - a.off[0], gy - a.off[1]], pressure: pr[pr.length >> 1] ?? 0.5 };
    this.regen(a, spec);
  }

  /** While the pen stays down after a snap: open shapes follow it with their end, closed ones scale and turn about their centre. */
  private adjustShape(a: Active, e: PointerEvent) {
    const sh = a.shape!;
    const [gx, gy] = toWorld(this.view, ...this.local(e));
    const p: Vec = [gx - a.off[0], gy - a.off[1]];
    const b = sh.base;
    let spec: ShapeSpec;
    if (b.kind === "line") spec = { ...b, b: p };
    else if (b.kind === "arc") spec = { ...b, b: p };
    else {
      const c: Vec = b.kind === "polygon" ? centroid(b.pts) : b.c;
      const d0 = Math.hypot(sh.grab[0] - c[0], sh.grab[1] - c[1]);
      const k = d0 > 1 ? Math.hypot(p[0] - c[0], p[1] - c[1]) / d0 : 1;
      const t = b.kind === "circle" ? 0 : Math.atan2(p[1] - c[1], p[0] - c[0]) - Math.atan2(sh.grab[1] - c[1], sh.grab[0] - c[0]);
      const cs = Math.cos(t) * k, sn = Math.sin(t) * k;
      spec = transformShape(b, [cs, sn, 0, -sn, cs, 0, c[0] - cs * c[0] + sn * c[1], c[1] - sn * c[0] - cs * c[1], 1]);
    }
    this.regen(a, spec);
  }

  /** Replace the active stroke's points with the shape's. */
  private regen(a: Active, spec: ShapeSpec) {
    a.shape!.spec = spec;
    const pts = shapePoints(spec, a.shape!.pressure).map(Math.fround);
    const em = new StampEmitter(a.stroke.def, a.stroke.size, this.curve, a.stroke.id);
    for (let i = 0; i < pts.length; i += POINT_STRIDE) em.add(pts[i], pts[i + 1], pts[i + 2], pts[i + 3], pts[i + 4], pts[i + 5]);
    a.emitter = em;
    a.stroke.points = pts;
    a.stroke.stamps = a.shown.stamps = em.stamps;
    a.stroke.count = a.shown.count = em.count;
    a.stroke.bbox = a.shown.bbox = em.bbox;
    a.stroke.ribbon = a.shown.ribbon = em.ribbon;
    this.render();
  }

  /** Screen positions of the shape's handles, for the overlay. */
  shapeOrigin(): [number, number] | null {
    const pg = this.shapeEdit && this.pages[this.shapeEdit.page];
    return pg ? origin(pg.rect) : null;
  }

  /** Show a shape being dragged by a handle, without touching the document. */
  previewShape(spec: ShapeSpec) {
    const ed = this.shapeEdit;
    const pg = ed && this.pages[ed.page];
    const s = pg?.strokes.find((x) => x.id === ed!.id);
    if (!ed || !pg || !s) return;
    if (!this.excluded.has(s.id)) {
      this.excluded.add(s.id);
      this.layerDirty = true;
    }
    ed.spec = spec;
    const pts = shapePoints(spec, s.points[2] ?? 0.5);
    this.overlay = [this.item(buildStroke({ ...s, points: pts }), pg)];
    this.schedule();
    this.changed();
  }

  /** Writes the dragged shape as one undo step. */
  commitShape(spec: ShapeSpec) {
    const ed = this.shapeEdit;
    const pg = ed && this.pages[ed.page];
    const s = pg?.strokes.find((x) => x.id === ed!.id);
    this.overlay = [];
    if (ed && s) {
      this.excluded.delete(s.id);
      ed.spec = spec;
      this.doc.rewriteStrokes(ed.page, [{ id: s.id, points: shapePoints(spec, s.points[2] ?? 0.5), shape: this.shapesEditable ? spec : null }]);
    }
    this.invalidate();
  }

  /** Show handles for a stored shape stroke (lasso tap), or hide them (null). */
  editShape(edit: ShapeEdit | null) {
    if (this.shapeEdit && this.excluded.delete(this.shapeEdit.id)) this.layerDirty = true;
    this.shapeEdit = edit;
    this.overlay = [];
    this.invalidate();
  }

  private onCancel = (e: PointerEvent) => {
    // The system took a touch back: it saw a palm, or the pen landing (Android cancels touches before the pen-down arrives).
    if (e.pointerType === "touch" && this.touches.has(e.pointerId) && this.selDrag?.pointerId !== e.pointerId) this.dropTouches(e.timeStamp);
    this.touchUp(e);
    this.touches.delete(e.pointerId);
    if (this.gesture && !this.gesture.ids.every((id) => this.touches.has(id))) this.gesture = null;
    if (this.panning?.pointerId === e.pointerId) this.panning = null;
    if (this.erasing?.pointerId === e.pointerId) this.onUp(e); // keep what was erased, undoable
    if (this.lasering === e.pointerId) this.onUp(e); // let it fade
    if (this.lassoing?.pointerId === e.pointerId) {
      this.lassoing = null;
      this.changed();
    }
    if (this.selDrag?.pointerId === e.pointerId) this.onUp(e); // keep the move
    if (this.active?.pointerId === e.pointerId) {
      this.active = null;
      this.schedule();
      this.changed();
    }
  };

  private touchUp(e: PointerEvent) {
    if (e.pointerType !== "touch") return;
    this.tracker.up(e.pointerId, e.timeStamp);
    if (this.tracker.count === 0 && this.touches.size <= 1) {
      clearInterval(this.tickTimer);
      this.tickTimer = 0;
    }
  }

  private onGesture(g: GestureEvent) {
    switch (g.kind) {
      case "tap":
        // The pinch began at once for responsiveness; a tap means it never should have moved.
        this.gesture = this.panning = null;
        this.setView(this.touchView);
        if (g.fingers === 2) this.undo();
        else this.redo();
        break;
      case "pinch-start":
        if (this.touches.size === 2 && !this.erasing && this.active?.pointerType !== "pen") {
          this.panning = null;
          this.startGesture();
        }
        break;
      case "scrub-start":
        this.gesture = this.panning = null;
        this.setView(this.touchView);
        this.scrub = 0;
        this.changed();
        break;
      case "scrub":
        for (let k = 0; k < Math.abs(g.steps); k++) {
          if (g.steps < 0) this.undo();
          else this.redo();
        }
        this.scrub! += g.steps;
        this.changed();
        break;
      case "scrub-end":
        this.scrub = null;
        this.changed();
        break;
      case "hold":
        if (this.active || this.erasing || this.lassoing || this.fingerHold === "none") return;
        this.panning = null;
        if (this.fingerHold === "lasso") this.touchLasso();
        else this.onHold?.(g.x, g.y);
        break;
    }
  }

  /** A finger held still on the page starts a lasso there; moving it draws the loop. */
  private touchLasso() {
    if (this.touches.size !== 1) return;
    const [[id, p]] = [...this.touches];
    const [wx, wy] = toWorld(this.view, ...p);
    const i = this.pageUnder(wx, wy);
    if (i < 0) return;
    const pg = this.pages[i];
    const [ox, oy] = origin(pg.rect);
    this.select(null);
    this.lassoing = { pointerId: id, page: pg, pts: [wx - ox, wy - oy], screen: [p] };
    this.changed();
  }

  /** A finger landing on the selection's box or handles moves or reshapes it. */
  private touchSelection(e: PointerEvent, p: Vec): boolean {
    const sel = this.sel;
    const pg = sel && this.pages[sel.page];
    if (!sel || !pg) return false;
    const h = handleAt(sel.box, sel.xf, this.view, p[0], p[1], origin(pg.rect));
    if (!h) return false;
    this.selDrag = { pointerId: e.pointerId, handle: h, start: toWorld(this.view, ...p), xf0: sel.xf };
    return true;
  }

  private startGesture() {
    const [ia, ib] = [...this.touches.keys()];
    const a = this.touches.get(ia)!;
    const b = this.touches.get(ib)!;
    this.gesture = { ids: [ia, ib], wa: toWorld(this.view, ...a), wb: toWorld(this.view, ...b) };
  }

  /** Erase every stroke the eraser disc sweeps between the last point and p. */
  private eraseAlong(p: Vec) {
    const er = this.erasing!;
    const rad = er.rad ?? ERASER_RADIUS / this.view.scale;
    const [x0, y0] = toWorld(this.view, ...er.last);
    const [x1, y1] = toWorld(this.view, ...p);
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / rad));
    const hits: [Y.Array<YStroke>, number, PageView][] = []; // index into pg.strokes (draw order)
    for (const pg of this.pages) {
      if (!this.visible(pg)) continue;
      const [ox, oy] = origin(pg.rect);
      for (let i = pg.strokes.length - 1; i >= 0; i--) {
        const s = pg.strokes[i];
        if (!this.editable(pg, s)) continue;
        for (let k = 0; k <= steps; k++) {
          if (hitStroke(s, x0 - ox + ((x1 - x0) * k) / steps, y0 - oy + ((y1 - y0) * k) / steps, rad)) {
            hits.push([pg.y.get("strokes") as Y.Array<YStroke>, i, pg]);
            break;
          }
        }
      }
    }
    er.last = p;
    if (!hits.length) return;
    if (er.mode === "stroke") {
      // Draw order isn't array order once there are layers: find each stored map, then delete by its index.
      this.doc.ydoc.transact(() => {
        for (const [arr, i, pg] of hits) {
          const at = arr.toArray().findIndex((m) => this.derived.get(m) === pg.strokes[i]);
          if (at >= 0) arr.delete(at, 1);
        }
      }, LOCAL);
      return;
    }
    for (const [arr, i, pg] of hits) {
      const s = pg.strokes[i];
      const [ox, oy] = origin(pg.rect);
      // Cut the centreline where it comes within the eraser plus the stroke's reach.
      const runs = cutStroke(s.points, x0 - ox, y0 - oy, x1 - ox, y1 - oy, rad + strokeExtent(s));
      if (!runs) continue;
      // Pieces keep the original's jitter seed, skipped to where they start, so texture doesn't reshuffle.
      const spacing = arcTo(s.points, s.points[s.points.length - POINT_STRIDE], s.points[s.points.length - POINT_STRIDE + 1]) / Math.max(1, s.count - 1);
      const pieces = runs.map((points) =>
        buildStroke({
          id: crypto.randomUUID(), brush: s.brush, def: s.def, color: s.color, size: s.size, pressure: s.pressure, points,
          layer: s.layer, opacity: s.opacity, shape: undefined,
          seed: s.seed ?? s.id,
          skip: (s.skip ?? 0) + (spacing > 0 ? Math.round(arcTo(s.points, points[0], points[1]) / spacing) : 0),
        }),
      );
      let root = er.root.get(s);
      if (!root) {
        root = arr.toArray().find((m) => this.derived.get(m) === s);
        if (!root) continue;
        er.cuts.set(root, { arr, pieces });
      } else {
        const cut = er.cuts.get(root)!;
        cut.pieces.splice(cut.pieces.indexOf(s), 1, ...pieces);
      }
      for (const n of pieces) er.root.set(n, root);
      pg.strokes.splice(i, 1, ...pieces); // shown now; stored at pen-up
    }
    this.layerDirty = true;
    this.schedule();
  }

  /** Writes a partial-erase gesture's cuts as one transaction (one undo step). */
  private commitCuts(er: Erasing) {
    if (!er.cuts.size) return;
    this.doc.ydoc.transact(() => {
      for (const [m, { arr, pieces }] of er.cuts) {
        const i = arr.toArray().indexOf(m);
        if (i < 0) continue;
        arr.delete(i, 1);
        arr.insert(
          i,
          pieces.map((n) => {
            const y = toY(n);
            this.derived.set(y, n); // already stamped: don't derive again
            return y;
          }),
        );
      }
    }, LOCAL);
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.rect.height : 1;
    let dx = e.deltaX * k;
    let dy = e.deltaY * k;
    // Pages running across: a plain mouse wheel scrolls sideways.
    if (this.arrange.flow === "horizontal" && !dx && !e.shiftKey) [dx, dy] = [dy, 0];
    const [x, y] = this.local(e);
    if (e.ctrlKey || e.metaKey) this.setView(zoomAt(this.view, x, y, Math.exp(-Math.max(-100, Math.min(100, dy)) * 0.005)));
    else if (e.altKey) this.setView(rotateAt(this.view, x, y, dy * 0.002));
    else this.setView(pan(this.view, -dx, -dy));
  };

  private onKey = (e: KeyboardEvent) => {
    if (e.key === " ") {
      this.space = e.type === "keydown";
      return;
    }
  };
}

function centroid(pts: Vec[]): Vec {
  let x = 0, y = 0;
  for (const p of pts) {
    x += p[0];
    y += p[1];
  }
  return [x / pts.length, y / pts.length];
}

function prevent(e: Event) {
  e.preventDefault();
}

function coalesced(e: PointerEvent): PointerEvent[] {
  const list = e.getCoalescedEvents?.();
  return list?.length ? list : [e];
}

/** Decodes a note asset (`assets/<sha>.<ext>`) from the open notes' files. */
