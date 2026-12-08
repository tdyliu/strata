import { BRUSHES, StampEmitter, type BrushId, type Curve } from "./brushes";
import { IDENTITY, pan, pinch, rotateAt, toWorld, zoomAt, type Vec, type View } from "./camera";
import { OneEuro } from "./filter";
import { DEFAULT_PRESSURE, compile, type PressureSpec } from "./pressure";
import type * as Y from "yjs";
import { LOCAL, NoteDoc, fromY, toY, type YStroke } from "../doc/note";
import { LatencyMeter } from "./latency";
import { Renderer, type DrawItem } from "./renderer";
import { hitStroke, type Stroke } from "./stroke";

export type Tool = BrushId | "eraser";

export interface EngineState {
  tool: Tool;
  color: string;
  size: number;
  pressure: PressureSpec;
  canUndo: boolean;
  canRedo: boolean;
  view: View;
  drawing: boolean;
  strokes: number;
  desynchronized: boolean;
}

interface Active {
  pointerId: number;
  pointerType: string;
  t0: number;
  fx: OneEuro;
  fy: OneEuro;
  emitter: StampEmitter;
  stroke: Stroke;
  /** What to show this frame: the emitter, or a clone extended with predicted points. */
  shown: DrawItem;
}

interface Erasing {
  pointerId: number;
  last: Vec;
}

const ERASER_RADIUS = 10; // CSS px
const SETTLE_MS = 120;

/** Input pipeline: pointer events → smoothed world points → stamps → renderer. */
export class InkEngine {
  /** Strokes of the shown page with derived stamps, mirrored from the Yjs doc. */
  readonly page = { strokes: [] as Stroke[] };
  doc!: NoteDoc;
  private yStrokes: Y.Array<YStroke> | null = null;
  /** Derived render data per stored stroke; Y.Maps are stable, so this survives undo and redo. */
  private derived = new WeakMap<YStroke, Stroke>();
  readonly latency = new LatencyMeter();
  readonly renderer: Renderer;
  view: View = IDENTITY;
  tool: Tool = "pen";
  color = "#22282A";
  size = 4;
  /** Treat as immutable: replace via set({ pressure }) so the compiled curve stays in step. */
  pressure: PressureSpec = DEFAULT_PRESSURE;
  /** Called with raw pen pressure on every pen sample (e.g. a live marker on the curve editor). */
  onPressure: ((p: number) => void) | null = null;
  private curve: Curve = compile(DEFAULT_PRESSURE);
  /** Once a pen has touched the canvas, fingers only navigate (palm rejection). */
  penSeen = false;

  private active: Active | null = null;
  private erasing: Erasing | null = null;
  private touches = new Map<number, Vec>();
  private gesture: { ids: [number, number]; wa: Vec; wb: Vec } | null = null;
  private panning: { pointerId: number; last: Vec } | null = null;
  private space = false;
  private rect = new DOMRect();
  private pendingInput = -1;
  private frame = 0;
  private layerDirty = true;
  /** View moved since the last rebuild; the layer is being resampled. */
  private viewStale = false;
  private settle = 0;
  private ro: ResizeObserver;

  constructor(
    readonly canvas: HTMLCanvasElement,
    private onChange: (s: EngineState) => void = () => {},
  ) {
    this.renderer = new Renderer(canvas);
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    const opts = { passive: false } as const;
    canvas.addEventListener("pointerdown", this.onDown, opts);
    canvas.addEventListener("pointermove", this.onMove, opts);
    canvas.addEventListener("pointerup", this.onUp, opts);
    canvas.addEventListener("pointercancel", this.onCancel, opts);
    canvas.addEventListener("wheel", this.onWheel, opts);
    canvas.addEventListener("contextmenu", prevent);
    canvas.addEventListener("webglcontextlost", prevent);
    canvas.addEventListener("webglcontextrestored", this.onRestore);
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("keyup", this.onKey);
    this.load(NoteDoc.create());
    this.resize();
  }

  /** Shows another document (a tab switch), at the given view. */
  load(doc: NoteDoc, view: View = IDENTITY) {
    this.active = this.erasing = null;
    this.yStrokes?.unobserve(this.onStrokes);
    // Undo/redo stacks change after a transaction's observers run, so they report separately.
    (this.doc as NoteDoc | undefined)?.undo.off("stack-item-added", this.changed);
    (this.doc as NoteDoc | undefined)?.undo.off("stack-item-popped", this.changed);
    doc.undo.on("stack-item-added", this.changed);
    doc.undo.on("stack-item-popped", this.changed);
    this.doc = doc;
    this.yStrokes = doc.strokes();
    this.yStrokes.observe(this.onStrokes);
    this.page.strokes = this.yStrokes.map(this.derive);
    this.view = view;
    this.renderer.setView(view);
    this.invalidate();
  }

  private derive = (m: YStroke): Stroke => {
    let s = this.derived.get(m);
    if (!s) this.derived.set(m, (s = fromY(m)));
    return s;
  };

  /** Any change to the stored strokes: local, undo/redo, or (later) remote. */
  private onStrokes = (ev: Y.YArrayEvent<YStroke>) => {
    const before = this.page.strokes.length;
    this.page.strokes = ev.target.map(this.derive);
    let kept = 0;
    let removed = 0;
    for (const d of ev.changes.delta) {
      kept += d.retain ?? 0;
      removed += d.delete ?? 0;
    }
    const appended = removed === 0 && kept === before && !!ev.changes.delta.at(-1)?.insert;
    if (appended && !this.layerDirty && !this.viewStale) {
      for (const s of this.page.strokes.slice(before)) this.renderer.append({ ...s, brush: BRUSHES[s.brush] });
      this.schedule();
      this.changed();
    } else {
      this.invalidate();
    }
  };

  destroy() {
    this.ro.disconnect();
    cancelAnimationFrame(this.frame);
    clearTimeout(this.settle);
    window.removeEventListener("keydown", this.onKey);
    window.removeEventListener("keyup", this.onKey);
  }

  get state(): EngineState {
    return {
      tool: this.tool,
      color: this.color,
      size: this.size,
      pressure: this.pressure,
      canUndo: this.doc.undo.canUndo(),
      canRedo: this.doc.undo.canRedo(),
      view: this.view,
      drawing: !!(this.active || this.erasing),
      strokes: this.page.strokes.length,
      desynchronized: this.renderer.desynchronized,
    };
  }

  set(patch: Partial<Pick<InkEngine, "tool" | "color" | "size" | "pressure">>) {
    Object.assign(this, patch);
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

  /** Back to 100% and upright, keeping the screen centre fixed. */
  resetView() {
    const cx = this.rect.width / 2;
    const cy = this.rect.height / 2;
    const v = rotateAt(this.view, cx, cy, -this.view.angle);
    this.setView(zoomAt(v, cx, cy, 1 / v.scale));
  }

  /** Moves are drawn by resampling the cached layer; a sharp rebuild follows once the view rests. */
  setView(v: View) {
    this.view = v;
    this.renderer.setView(v);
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
    this.layerDirty = true;
    this.schedule();
    this.changed();
  }

  private schedule() {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.render());
  }

  private *items(): Generator<DrawItem> {
    for (const s of this.page.strokes) yield { ...s, brush: BRUSHES[s.brush] };
  }

  render() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (this.layerDirty || (this.viewStale && (this.active || this.erasing))) {
      this.renderer.rebuild(this.items());
      this.layerDirty = this.viewStale = false;
      clearTimeout(this.settle);
    }
    this.renderer.present(this.active ? [this.active.shown] : []);
    if (this.pendingInput >= 0) {
      this.latency.add(performance.now() - this.pendingInput);
      this.pendingInput = -1;
    }
  }

  private resize() {
    this.rect = this.canvas.getBoundingClientRect();
    this.renderer.resize(this.rect.width, this.rect.height, devicePixelRatio || 1);
    this.layerDirty = true;
    this.render();
  }

  private onRestore = () => {
    this.renderer.init();
    this.renderer.setView(this.view);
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
      this.touches.set(e.pointerId, p);
      if (this.touches.size === 2 && !this.erasing && this.active?.pointerType !== "pen") {
        this.active = null; // a finger stroke becomes a pinch: drop it
        this.panning = null;
        this.startGesture();
        this.changed();
        this.schedule();
        return;
      }
      if (this.touches.size > 1 || this.active || this.erasing || this.gesture) return;
      if (this.penSeen) {
        this.panning = { pointerId: e.pointerId, last: p }; // one finger pans once a pen is in play
        return;
      }
    } else if (e.pointerType === "pen") {
      this.penSeen = true;
      // A palm landed first: whatever it started (stroke, pan, pinch) yields to the pen.
      if (this.active?.pointerType === "touch") this.active = null;
      if (this.panning && this.touches.has(this.panning.pointerId)) this.panning = null;
      this.gesture = null;
    }
    if (e.pointerType === "mouse" && (e.button === 1 || (e.button === 0 && this.space))) {
      this.canvas.setPointerCapture(e.pointerId);
      this.panning = { pointerId: e.pointerId, last: p };
      return;
    }
    if ((e.button !== 0 && e.button !== 5) || this.active || this.erasing) return;
    this.canvas.setPointerCapture(e.pointerId);
    // Eraser tool, the pen's eraser end (button 5 / buttons 32), or the barrel button held.
    const erase =
      this.tool === "eraser" || e.button === 5 || (e.buttons & 32) !== 0 || (e.pointerType === "pen" && (e.buttons & 2) !== 0);
    if (erase) {
      this.doc.undo.stopCapturing(); // one gesture, one undo step
      this.erasing = { pointerId: e.pointerId, last: p };
      this.eraseAlong(p);
    } else {
      this.begin(e);
    }
    this.changed();
  };

  private begin(e: PointerEvent) {
    const brush = BRUSHES[this.tool as BrushId];
    const emitter = new StampEmitter(brush, this.size, this.curve);
    const stroke: Stroke = {
      id: crypto.randomUUID(),
      brush: brush.id,
      color: this.color,
      size: this.size,
      pressure: this.pressure,
      points: [],
      stamps: emitter.stamps,
      count: 0,
      bbox: emitter.bbox,
    };
    const shown = { stamps: emitter.stamps, count: 0, bbox: emitter.bbox, color: this.color, brush };
    this.active = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      t0: e.timeStamp,
      fx: new OneEuro(),
      fy: new OneEuro(),
      emitter,
      stroke,
      shown,
    };
    this.sample(this.active, e, true);
    this.showActive(this.active, e);
  }

  /** Smooth one event in screen space, convert to world, feed the stroke. */
  private sample(a: Active, e: PointerEvent, commit: boolean) {
    const [x, y] = this.local(e);
    const sx = a.fx.filter(x, e.timeStamp);
    const sy = a.fy.filter(y, e.timeStamp);
    const [wx, wy] = toWorld(this.view, sx, sy);
    const p = e.pointerType === "pen" ? e.pressure : 0.5;
    if (commit && e.pointerType === "pen") this.onPressure?.(p);
    a.emitter.add(wx, wy, p, e.tiltX, e.tiltY);
    if (commit) a.stroke.points.push(wx, wy, p, e.tiltX, e.tiltY, e.timeStamp - a.t0);
  }

  /** Extend a throwaway copy of the stroke with predicted events, for display only. */
  private showActive(a: Active, e: PointerEvent) {
    const predicted = e.getPredictedEvents?.() ?? [];
    let src = a.emitter;
    if (predicted.length) {
      const ghost: Active = { ...a, fx: a.fx.clone(), fy: a.fy.clone(), emitter: a.emitter.clone() };
      for (const pe of predicted) this.sample(ghost, pe, false);
      src = ghost.emitter;
    }
    a.shown.stamps = src.stamps;
    a.shown.count = src.count;
    a.shown.bbox = src.bbox;
  }

  private onMove = (e: PointerEvent) => {
    if (e.pointerType === "touch" && this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, this.local(e));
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
      this.setView(pan(this.view, p[0] - this.panning.last[0], p[1] - this.panning.last[1]));
      this.panning.last = p;
      return;
    }
    if (this.erasing?.pointerId === e.pointerId) {
      for (const ce of coalesced(e)) this.eraseAlong(this.local(ce));
      return;
    }
    const a = this.active;
    if (a?.pointerId !== e.pointerId) return;
    for (const ce of coalesced(e)) this.sample(a, ce, true);
    this.showActive(a, e);
    if (this.pendingInput < 0) this.pendingInput = e.timeStamp;
    // A desynchronized canvas can present straight from the event handler, skipping a frame of compositor wait.
    if (this.renderer.desynchronized) this.render();
    else this.schedule();
  };

  private onUp = (e: PointerEvent) => {
    this.touches.delete(e.pointerId);
    if (this.gesture && !this.gesture.ids.every((id) => this.touches.has(id))) this.gesture = null;
    if (this.panning?.pointerId === e.pointerId) this.panning = null;
    if (this.erasing?.pointerId === e.pointerId) {
      this.erasing = null;
      this.changed();
      return;
    }
    const a = this.active;
    if (a?.pointerId !== e.pointerId) return;
    this.active = null;
    // Drop predicted tail; pointerup itself carries pressure 0, so it is not sampled.
    const s = a.stroke;
    s.stamps = a.emitter.stamps;
    s.count = a.emitter.count;
    s.bbox = a.emitter.bbox;
    const m = toY(s);
    this.derived.set(m, s); // already stamped: don't derive again
    this.doc.undo.stopCapturing();
    this.doc.ydoc.transact(() => this.yStrokes!.push([m]), LOCAL); // onStrokes appends it to the layer
    this.render();
    this.changed();
  };

  private onCancel = (e: PointerEvent) => {
    this.touches.delete(e.pointerId);
    if (this.gesture && !this.gesture.ids.every((id) => this.touches.has(id))) this.gesture = null;
    if (this.panning?.pointerId === e.pointerId) this.panning = null;
    if (this.erasing?.pointerId === e.pointerId) this.onUp(e); // keep what was erased, undoable
    if (this.active?.pointerId === e.pointerId) {
      this.active = null;
      this.schedule();
      this.changed();
    }
  };

  private startGesture() {
    const [ia, ib] = [...this.touches.keys()];
    const a = this.touches.get(ia)!;
    const b = this.touches.get(ib)!;
    this.gesture = { ids: [ia, ib], wa: toWorld(this.view, ...a), wb: toWorld(this.view, ...b) };
  }

  /** Erase every stroke the eraser disc sweeps between the last point and p. */
  private eraseAlong(p: Vec) {
    const er = this.erasing!;
    const rad = ERASER_RADIUS / this.view.scale;
    const [x0, y0] = toWorld(this.view, ...er.last);
    const [x1, y1] = toWorld(this.view, ...p);
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / rad));
    const hits: number[] = [];
    for (let i = this.page.strokes.length - 1; i >= 0; i--) {
      const s = this.page.strokes[i];
      for (let k = 0; k <= steps; k++) {
        if (hitStroke(s, x0 + ((x1 - x0) * k) / steps, y0 + ((y1 - y0) * k) / steps, rad)) {
          hits.push(i);
          break;
        }
      }
    }
    er.last = p;
    // Descending, so each index is still valid when its turn comes.
    if (hits.length) this.doc.ydoc.transact(() => hits.forEach((i) => this.yStrokes!.delete(i, 1)), LOCAL);
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.rect.height : 1;
    const dx = e.deltaX * k;
    const dy = e.deltaY * k;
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
    if (e.type !== "keydown" || !(e.ctrlKey || e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (k === "z" && e.shiftKey) this.redo();
    else if (k === "z") this.undo();
    else if (k === "y") this.redo();
    else if (k === "0") this.resetView();
    else return;
    e.preventDefault();
  };
}

function prevent(e: Event) {
  e.preventDefault();
}

function coalesced(e: PointerEvent): PointerEvent[] {
  const list = e.getCoalescedEvents?.();
  return list?.length ? list : [e];
}
