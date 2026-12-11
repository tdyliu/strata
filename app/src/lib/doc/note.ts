import * as Y from "yjs";
import { MAX_STAMPS_PER_STROKE, brushHash, normalize, type BrushDef } from "../brush/def";
import { LEGACY } from "../brush/defaults";
import { isPressureSpec, type PressureSpec } from "../ink/pressure";
import { POINT_STRIDE, buildStroke, type ShapeSpec, type Stroke } from "../ink/stroke";
import { assetName, readBg, type Bg } from "./background";
import { itemAssets, itemMap, writeText, type Item, type NewItem } from "./items";
import { BASE_LAYER, layerMap, layerOf, readLayers, type Layer } from "./layers";
import { DEFAULT_SETUP, layoutPages, pageSize, pageSizeOf, readSetup, type Setup } from "./paper";

/** Transaction origin for edits made on this device; only these are undoable. */
export const LOCAL = Symbol("local");
/** Origin for loading a saved file: not an edit, so neither undoable nor dirtying. */
export const LOAD = Symbol("load");
/** Origin for ink synced from another device: dirtying (so it saves) but never undoable here. */
export const REMOTE = Symbol("remote");

export type YStroke = Y.Map<unknown>;

/**
 * A note: `pages` is a Y.Array of Y.Map { id, strokes: Y.Array<YStroke> }.
 * Each stroke is a Y.Map so brush, colour and size stay separately editable and mergeable;
 * its points are one float32 blob, since they never change after the stroke ends.
 * gc is off so every past state stays reconstructable from a Yjs snapshot (revision history).
 */
export class NoteDoc {
  readonly ydoc = new Y.Doc({ gc: false });
  readonly undo: Y.UndoManager;
  readonly pages = this.ydoc.getArray<Y.Map<unknown>>("pages");
  /** Page setup (see `Setup`). Empty in files from before phase 3, which read as an infinite canvas. */
  readonly setupMap = this.ydoc.getMap<unknown>("setup");

  private constructor(update?: Uint8Array) {
    if (update) Y.applyUpdate(this.ydoc, update, LOAD);
    else this.ydoc.transact(() => Object.entries(DEFAULT_SETUP).forEach(([k, v]) => this.setupMap.set(k, v)), LOAD);
    if (this.pages.length === 0) this.ydoc.transact(() => this.pages.push([newPage(this.setup.template)]), LOAD);
    // Each stroke or erase is one step: callers split steps with stopCapturing(), not by time.
    this.undo = new Y.UndoManager([this.pages, this.setupMap], {
      trackedOrigins: new Set([LOCAL]),
      captureTimeout: 2 ** 31,
    });
  }

  get setup(): Setup {
    return readSetup(this.setupMap);
  }

  /** One undo step. With `allPages`, a template change also restyles every existing page. */
  setSetup(patch: Partial<Setup>, allPages = false) {
    this.step(() => {
      if (this.setupMap.get("paper") === undefined)
        Object.entries(this.setup).forEach(([k, v]) => this.setupMap.set(k, v)); // pin legacy values first
      Object.entries(patch).forEach(([k, v]) => this.setupMap.set(k, v));
      if (allPages && patch.template) this.pages.forEach((p) => p.set("template", patch.template));
    });
  }

  /** Adds a page; it takes the size (not the background) of the page before it, if that has its own. */
  addPage(at: number, template = this.setup.template) {
    this.step(() => {
      const p = newPage(template);
      const prev = at > 0 ? this.pages.get(at - 1) : undefined;
      if (prev?.get("w") !== undefined) {
        p.set("w", prev.get("w"));
        p.set("h", prev.get("h"));
      }
      this.pages.insert(at, [p]);
    });
  }

  /** Sets (or with null clears) the background of pages, optionally with their own size. One undo step. */
  setPageBg(indices: number[], bg: Bg | null, size?: [number, number]) {
    this.step(() => {
      for (const i of indices) {
        const p = this.pages.get(i);
        if (!p) continue;
        if (bg) p.set("bg", { ...bg });
        else p.delete("bg");
        if (size) {
          p.set("w", size[0]);
          p.set("h", size[1]);
        }
      }
    });
  }

  /**
   * Turns pages a quarter turn (1 clockwise, -1 counter-clockwise) with their ink, in one undo step.
   * Page-local points are rewritten so ink keeps its place on the paper; a snapped shape loses its
   * handles, which no longer match.
   */
  rotatePages(indices: number[], quarter: 1 | -1) {
    this.step(() => {
      for (const i of indices) {
        const p = this.pages.get(i);
        if (!p) continue;
        if (p.get("w") === undefined) {
          const [w, h] = pageSize(this.setup);
          p.set("w", w);
          p.set("h", h);
        }
        const [W, H] = pageSizeOf(this.setup, p);
        const turn = (x: number, y: number): [number, number] => (quarter === 1 ? [H - y, x] : [y, W - x]);
        for (const m of (p.get("strokes") as Y.Array<YStroke>).toArray()) {
          const pts = new Float32Array((m.get("points") as Uint8Array).slice().buffer);
          for (let k = 0; k + 1 < pts.length; k += POINT_STRIDE) [pts[k], pts[k + 1]] = turn(pts[k], pts[k + 1]);
          m.set("points", new Uint8Array(pts.buffer));
          if (m.has("shape")) m.delete("shape");
        }
        rotateMarks(p, turn);
        (p.get("items") as Y.Array<Y.Map<unknown>> | undefined)?.forEach((m) => {
          const [x, y] = turn(Number(m.get("x")), Number(m.get("y")));
          m.set("x", x);
          m.set("y", y);
          m.set("rot", ((((Number(m.get("rot")) || 0) + 90 * quarter) % 360) + 360) % 360);
        });
        p.set("rotate", (((Number(p.get("rotate")) || 0) + 90 * quarter) % 360 + 360) % 360);
      }
    });
  }

  /** Inserts pages with backgrounds at `at` (PDF pages, images), in one undo step. */
  addPagesWithBg(at: number, items: { bg: Bg; size: [number, number]; rotate?: number }[]) {
    this.step(() =>
      this.pages.insert(
        at,
        items.map((it) => bgPage(it)),
      ),
    );
  }

  duplicatePage(i: number) {
    this.step(() => {
      this.pages.insert(i + 1, [withNewId(this.pages.get(i).clone())]);
      renewItemIds(this.pages.get(i + 1));
    });
  }

  /** Yjs has no move: the page is cloned (same id) and the original deleted, in one step. */
  movePage(from: number, to: number) {
    if (from === to) return;
    this.step(() => {
      const p = this.pages.get(from).clone();
      this.pages.delete(from, 1);
      this.pages.insert(to, [p]);
    });
  }

  /** Deletes pages by index; the first page left standing is kept if all are chosen. */
  deletePages(indices: number[]) {
    const del = [...new Set(indices)].filter((i) => i >= 0 && i < this.pages.length).sort((a, b) => b - a);
    if (del.length >= this.pages.length) del.pop();
    if (del.length) this.step(() => del.forEach((i) => this.pages.delete(i, 1)));
  }

  /** Detached copies of pages and the brush snapshots their strokes use, for `insertPages` into another note. */
  exportPages(indices: number[]): PageExport {
    const pages = indices.map((i) => this.pages.get(i).clone());
    const map = brushes(this.ydoc);
    const used: Record<string, string> = {};
    for (const i of indices)
      for (const m of this.strokes(i).toArray()) {
        const key = String(m.get("brush"));
        const json = map.get(key);
        if (typeof json === "string") used[key] = json;
      }
    const assets = [
      ...new Set(
        indices.flatMap((i) => {
          const p = this.pages.get(i);
          const bg = readBg(p);
          const items = (p.get("items") as Y.Array<Y.Map<unknown>> | undefined)?.toArray() ?? [];
          return [...(bg ? [assetName(bg)] : []), ...items.flatMap(itemAssets)];
        }),
      ),
    ];
    return { pages, brushes: used, assets };
  }

  insertPages(at: number, exp: PageExport) {
    this.step(() => {
      const map = brushes(this.ydoc);
      for (const [key, json] of Object.entries(exp.brushes)) if (!map.has(key)) map.set(key, json);
      this.pages.insert(at, exp.pages.map(withNewId));
      for (let k = 0; k < exp.pages.length; k++) renewItemIds(this.pages.get(at + k));
    });
  }

  /** Adds finished strokes (a placed signature, say) to a page as one undo step; returns their new ids. */
  addStrokes(page: number, strokes: Stroke[]): string[] {
    const ids = strokes.map(() => crypto.randomUUID());
    this.step(() => {
      const ys = strokes.map((s, i) => toY({ ...s, id: ids[i], brush: useBrush(this.ydoc, s.def) }));
      this.strokes(page).push(ys);
    });
    return ids;
  }

  /** Some stroke uses a redaction marker: saving over the PDF would only hide, not remove, what's under it. */
  hasRedaction(): boolean {
    for (const p of this.pages)
      for (const m of (p.get("strokes") as Y.Array<YStroke> | undefined) ?? []) if (brushOf(this.ydoc, String(m.get("brush"))).redact) return true;
    return false;
  }

  /**
   * Pages to Canvas: every page's strokes and objects move onto the first page at the place
   * they had in the page stack, and the paper becomes infinite. One undo step. Refused when a
   * page has a PDF or picture background (those pages can't become canvas).
   */
  toCanvas(): { ok: true } | { ok: false; reason: string } {
    if (this.pages.toArray().some((p) => readBg(p))) return { ok: false, reason: "This note has PDF or picture pages." };
    const s = this.setup;
    const rects = layoutPages(s, this.pages.map((p) => pageSizeOf(s, p)));
    const keep = new Set(this.layers(0).map((l) => l.id));
    this.step(() => {
      if (this.setupMap.get("paper") === undefined) Object.entries(s).forEach(([k, v]) => this.setupMap.set(k, v));
      for (let i = 1; i < this.pages.length; i++) {
        const { x: dx, y: dy } = rects[i];
        const moved = this.strokes(i).map((m) => {
          const c = m.clone();
          c.set("points", pointBlob(offsetPoints(readPoints(m), dx - rects[0].x, dy - rects[0].y)));
          if (!keep.has(String(c.get("layer")))) c.delete("layer");
          return c;
        });
        const objs = this.items(i).map((m) => {
          const c = m.clone();
          c.set("x", Number(m.get("x")) + dx - rects[0].x);
          c.set("y", Number(m.get("y")) + dy - rects[0].y);
          if (!keep.has(String(c.get("layer")))) c.delete("layer");
          return c;
        });
        if (moved.length) this.strokes(0).push(moved);
        if (objs.length) this.items(0).push(objs);
      }
      if (this.pages.length > 1) this.pages.delete(1, this.pages.length - 1);
      this.pages.get(0).delete("w");
      this.pages.get(0).delete("h");
      this.setupMap.set("paper", "infinite");
    });
    return { ok: true };
  }

  /** Canvas to Pages: one custom page around all the ink, with a margin; at least A4. One undo step. */
  toPages() {
    const M = 48;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const m of this.strokes(0)) {
      const p = readPoints(m);
      for (let i = 0; i + 1 < p.length; i += 6) (x0 = Math.min(x0, p[i])), (x1 = Math.max(x1, p[i])), (y0 = Math.min(y0, p[i + 1])), (y1 = Math.max(y1, p[i + 1]));
    }
    for (const m of this.items(0)) {
      const [x, y, w, h] = ["x", "y", "w", "h"].map((k) => Number(m.get(k)) || 0);
      (x0 = Math.min(x0, x - w / 2)), (x1 = Math.max(x1, x + w / 2)), (y0 = Math.min(y0, y - h / 2)), (y1 = Math.max(y1, y + h / 2));
    }
    if (!Number.isFinite(x0)) [x0, y0, x1, y1] = [0, 0, 0, 0];
    const [aw, ah] = pageSize({ ...this.setup, paper: "a4", landscape: false });
    const w = Math.max(aw, x1 - x0 + 2 * M);
    const h = Math.max(ah, y1 - y0 + 2 * M);
    const dx = M - x0;
    const dy = M - y0;
    this.step(() => {
      for (const m of this.strokes(0)) m.set("points", pointBlob(offsetPoints(readPoints(m), dx, dy)));
      for (const m of this.items(0)) (m.set("x", Number(m.get("x")) + dx), m.set("y", Number(m.get("y")) + dy));
      Object.entries({ ...this.setup, paper: "custom", w, h, landscape: false }).forEach(([k, v]) => this.setupMap.set(k, v));
    });
  }

  /** Runs several edits as one undo step (nested steps join it). */
  group(fn: () => void) {
    this.step(fn);
  }

  private step(fn: () => void) {
    this.undo.stopCapturing();
    this.ydoc.transact(fn, LOCAL);
    this.undo.stopCapturing();
  }

  /**
   * A new note. `setup` overrides the defaults (a folder's default template, say); `pages`
   * replaces the first blank page with background pages (an opened PDF). Neither is undoable.
   */
  static create(setup?: Partial<Setup>, pages?: { bg: Bg; size: [number, number]; rotate?: number }[]): NoteDoc {
    const d = new NoteDoc();
    if (!setup && !pages) return d;
    d.ydoc.transact(() => {
      Object.entries(setup ?? {}).forEach(([k, v]) => d.setupMap.set(k, v));
      if (setup?.template) d.pages.get(0).set("template", setup.template);
      if (pages?.length) {
        d.pages.delete(0, d.pages.length);
        d.pages.insert(0, pages.map((it) => bgPage(it)));
      }
    }, LOAD);
    return d;
  }

  static load(update: Uint8Array): NoteDoc {
    return new NoteDoc(update);
  }

  get pageIds(): string[] {
    return this.pages.map((p) => p.get("id") as string);
  }

  /** Changes brush, colour or size of the given strokes on one page, as one undo step. */
  restyle(page: number, ids: string[], patch: Partial<{ brush: string; color: string; size: number }>) {
    const want = new Set(ids);
    this.undo.stopCapturing();
    this.ydoc.transact(() => {
      for (const m of this.strokes(page)) {
        if (!want.has(String(m.get("id")))) continue;
        for (const [k, v] of Object.entries(patch)) m.set(k, v);
      }
    }, LOCAL);
    this.undo.stopCapturing();
  }

  // ---- layers ----------------------------------------------------------

  layers(page: number): Layer[] {
    return readLayers(this.pages.get(page));
  }

  /** The page's layer array, pinning the implicit base layer first. Call inside a transaction. */
  private layerArray(page: number): Y.Array<Y.Map<unknown>> {
    const p = this.pages.get(page);
    const arr = p.get("layers");
    if (arr instanceof Y.Array && arr.length) return arr as Y.Array<Y.Map<unknown>>;
    const fresh = new Y.Array<Y.Map<unknown>>();
    fresh.push([layerMap(BASE_LAYER)]);
    p.set("layers", fresh);
    return fresh;
  }

  private layerIndex(arr: Y.Array<Y.Map<unknown>>, id: string): number {
    return arr.toArray().findIndex((m) => m.get("id") === id);
  }

  /** Adds a layer above `above` (default: the top) and returns its id. */
  addLayer(page: number, above?: string): string {
    const id = crypto.randomUUID();
    const n = Math.max(0, ...this.layers(page).map((l) => Number(/^Layer (\d+)$/.exec(l.name)?.[1] ?? 0))) + 1;
    this.step(() => {
      const arr = this.layerArray(page);
      const at = above ? this.layerIndex(arr, above) : -1;
      arr.insert(at < 0 ? arr.length : at + 1, [layerMap({ ...BASE_LAYER, id, name: `Layer ${n}` })]);
    });
    return id;
  }

  setLayer(page: number, id: string, patch: Partial<Omit<Layer, "id">>) {
    this.step(() => {
      const arr = this.layerArray(page);
      const m = arr.get(this.layerIndex(arr, id));
      if (m) for (const [k, v] of Object.entries(patch)) m.set(k, k === "opacity" ? clamp01(Number(v)) : v);
    });
  }

  moveLayer(page: number, from: number, to: number) {
    if (from === to) return;
    this.step(() => {
      const arr = this.layerArray(page);
      if (from < 0 || from >= arr.length) return;
      const m = arr.get(from).clone();
      arr.delete(from, 1);
      arr.insert(Math.max(0, Math.min(arr.length, to)), [m]);
    });
  }

  /** How many strokes a layer holds. */
  layerStrokeCount(page: number, id: string): number {
    const layers = this.layers(page);
    let n = 0;
    for (const m of this.strokes(page)) if (layerOf(m.get("layer"), layers) === id) n++;
    return n;
  }

  /** Deletes a layer and its strokes. A page's last layer is never deleted. */
  deleteLayer(page: number, id: string) {
    const layers = this.layers(page);
    if (layers.length < 2 || !layers.some((l) => l.id === id)) return;
    this.step(() => {
      const strokes = this.strokes(page);
      for (let i = strokes.length - 1; i >= 0; i--) if (layerOf(strokes.get(i).get("layer"), layers) === id) strokes.delete(i, 1);
      const items = this.items(page);
      for (let i = items.length - 1; i >= 0; i--) {
        const m = items.get(i);
        if (m.get("kind") !== "sticky" && layerOf(m.get("layer"), layers) === id) items.delete(i, 1);
      }
      const arr = this.layerArray(page);
      arr.delete(this.layerIndex(arr, id), 1);
    });
  }

  // ---- stroke batches ----------------------------------------------------

  private each(page: number, ids: string[], fn: (m: YStroke, i: number) => void) {
    const want = new Set(ids);
    this.strokes(page).forEach((m, i) => want.has(String(m.get("id"))) && fn(m, i));
  }

  moveToLayer(page: number, ids: string[], layer: string) {
    this.step(() => this.each(page, ids, (m) => m.set("layer", layer)));
  }

  deleteStrokes(page: number, ids: string[]) {
    const at: number[] = [];
    this.each(page, ids, (_, i) => at.push(i));
    if (at.length) this.step(() => at.reverse().forEach((i) => this.strokes(page).delete(i, 1)));
  }

  /** Copies strokes, offset by (dx, dy), after the last original. Copies keep the originals' texture. */
  duplicateStrokes(page: number, ids: string[], dx: number, dy: number): string[] {
    const copies: YStroke[] = [];
    let last = -1;
    this.each(page, ids, (m, i) => {
      const c = m.clone();
      c.set("id", crypto.randomUUID());
      if (!m.has("seed")) c.set("seed", String(m.get("id")));
      c.set("points", pointBlob(offsetPoints(readPoints(m), dx, dy)));
      copies.push(c);
      last = i;
    });
    if (copies.length) this.step(() => this.strokes(page).insert(last + 1, copies));
    return copies.map((c) => String(c.get("id")));
  }

  /** Replaces strokes' points (and size; shape null removes it) in one step. */
  rewriteStrokes(page: number, edits: { id: string; points: number[]; size?: number; shape?: ShapeSpec | null }[]) {
    const byId = new Map(edits.map((e) => [e.id, e]));
    this.step(() =>
      this.each(page, [...byId.keys()], (m) => {
        const e = byId.get(String(m.get("id")))!;
        m.set("points", pointBlob(e.points));
        if (e.size !== undefined) m.set("size", e.size);
        if (e.shape === null) m.delete("shape");
        else if (e.shape) m.set("shape", JSON.stringify(e.shape));
      }),
    );
  }

  /** Moves strokes to another page, offsetting their points by (dx, dy), in one step. */
  /** Moves strokes and objects to another page, offset by (dx, dy). One undo step. */
  rehome(from: number, to: number, ids: string[], dx: number, dy: number) {
    if (from === to) return;
    const moved: YStroke[] = [];
    const at: number[] = [];
    this.each(from, ids, (m, i) => {
      const c = m.clone();
      c.set("points", pointBlob(offsetPoints(readPoints(m), dx, dy)));
      moved.push(c);
      at.push(i);
    });
    const objs: Y.Map<unknown>[] = [];
    const objAt: number[] = [];
    this.eachItem(from, ids, (m, i) => {
      const c = m.clone();
      c.set("x", Number(m.get("x")) + dx);
      c.set("y", Number(m.get("y")) + dy);
      objs.push(c);
      objAt.push(i);
    });
    if (!moved.length && !objs.length) return;
    this.step(() => {
      at.reverse().forEach((i) => this.strokes(from).delete(i, 1));
      if (moved.length) this.strokes(to).push(moved);
      objAt.reverse().forEach((i) => this.items(from).delete(i, 1));
      if (objs.length) this.items(to).push(objs);
    });
  }

  // ---- objects (format 5) ------------------------------------------------

  /** The page's objects, created on first use. */
  items(page: number): Y.Array<Y.Map<unknown>> {
    const p = this.pages.get(page);
    const arr = p.get("items");
    if (arr instanceof Y.Array) return arr as Y.Array<Y.Map<unknown>>;
    const fresh = new Y.Array<Y.Map<unknown>>();
    if (p.doc) this.ydoc.transact(() => p.set("items", fresh), LOAD);
    else p.set("items", fresh);
    return fresh;
  }

  private eachItem(page: number, ids: string[], fn: (m: Y.Map<unknown>, i: number) => void) {
    const want = new Set(ids);
    this.items(page).forEach((m, i) => want.has(String(m.get("id"))) && fn(m, i));
  }

  /** Adds an object on top of its layer's objects; returns its id. One undo step. */
  addItem(page: number, init: NewItem): string {
    const id = crypto.randomUUID();
    this.step(() => this.items(page).push([itemMap({ ...init, id } as Item)]));
    return id;
  }

  /** Patches objects' fields (a `text` patch replaces the typed text). One undo step. */
  updateItems(page: number, edits: { id: string; patch: Partial<Item> }[]) {
    const byId = new Map(edits.map((e) => [e.id, e.patch]));
    this.step(() =>
      this.eachItem(page, [...byId.keys()], (m) => {
        for (const [k, v] of Object.entries(byId.get(String(m.get("id")))!)) {
          if (k === "id") continue;
          if (k === "text" && typeof v === "string") writeText(m, v);
          else if (v === undefined) m.delete(k);
          else m.set(k, v);
        }
      }),
    );
  }

  setItemText(page: number, id: string, text: string) {
    this.step(() => this.eachItem(page, [id], (m) => writeText(m, text)));
  }

  deleteItems(page: number, ids: string[]) {
    const at: number[] = [];
    this.eachItem(page, ids, (_, i) => at.push(i));
    if (at.length) this.step(() => at.reverse().forEach((i) => this.items(page).delete(i, 1)));
  }

  /** Copies objects, offset by (dx, dy), after the last original; returns the copies' ids. */
  duplicateItems(page: number, ids: string[], dx: number, dy: number): string[] {
    const copies: Y.Map<unknown>[] = [];
    let last = -1;
    this.eachItem(page, ids, (m, i) => {
      const c = m.clone();
      c.set("id", crypto.randomUUID());
      c.set("x", Number(m.get("x")) + dx);
      c.set("y", Number(m.get("y")) + dy);
      copies.push(c);
      last = i;
    });
    if (copies.length) this.step(() => this.items(page).insert(last + 1, copies));
    return copies.map((c) => String(c.get("id")));
  }

  /** Moves objects to a layer; stickies sit above every layer and are skipped. */
  itemsToLayer(page: number, ids: string[], layer: string) {
    this.step(() => this.eachItem(page, ids, (m) => m.get("kind") !== "sticky" && m.set("layer", layer)));
  }

  strokes(page = 0): Y.Array<YStroke> {
    return this.pages.get(page).get("strokes") as Y.Array<YStroke>;
  }

  encode(): Uint8Array {
    return Y.encodeStateAsUpdate(this.ydoc);
  }

  /** What this copy holds (`Y.encodeStateVector`), so sync sends only what it lacks. */
  stateVector(): Uint8Array {
    return Y.encodeStateVector(this.ydoc);
  }

  /** Applies another device's edits. They render through the usual observers but stay off the undo stack. */
  applyRemote(update: Uint8Array) {
    Y.applyUpdate(this.ydoc, update, REMOTE);
  }

  /** The note as it was at `snap` (from `snapshot()`), as a separate doc with its own fresh history. */
  atSnapshot(snap: Uint8Array): NoteDoc {
    const past = Y.createDocFromSnapshot(this.ydoc, Y.decodeSnapshot(snap));
    const d = NoteDoc.load(Y.encodeStateAsUpdate(past));
    past.destroy();
    return d;
  }

  /**
   * Makes this note look like `past`, as one undo step. Pages that match the past are left alone,
   * so their strokes keep their history and renderer caches; the rest are deleted or replaced by copies.
   */
  restoreFrom(past: NoteDoc) {
    const json = (m: Y.Map<unknown>) => JSON.stringify(m.toJSON());
    const was = new Map(past.pages.map((p, i) => [p.get("id") as string, { page: p, i }]));
    this.undo.stopCapturing();
    this.ydoc.transact(() => {
      for (const k of [...this.setupMap.keys()]) if (!past.setupMap.has(k)) this.setupMap.delete(k);
      for (const [k, v] of past.setupMap.entries())
        if (JSON.stringify(this.setupMap.get(k)) !== JSON.stringify(v)) this.setupMap.set(k, v instanceof Y.AbstractType ? v.clone() : v);
      // Keep unchanged pages that are still in past order; everything else goes.
      let last = -1;
      for (let i = 0; i < this.pages.length; ) {
        const p = this.pages.get(i);
        const w = was.get(p.get("id") as string);
        if (w && w.i > last && json(p) === json(w.page)) {
          last = w.i;
          i++;
        } else this.pages.delete(i, 1);
      }
      // Fill the gaps with copies of the past pages.
      past.pages.forEach((p, i) => {
        if (this.pages.get(i)?.get("id") !== p.get("id")) this.pages.insert(i, [p.clone()]);
      });
    }, LOCAL);
    this.undo.stopCapturing();
  }

  /** A marker of the current state; with gc off, enough to rebuild this revision later. */
  snapshot(): Uint8Array {
    return Y.encodeSnapshot(Y.snapshot(this.ydoc));
  }

  destroy() {
    this.undo.destroy();
    this.ydoc.destroy();
  }
}

/** Turns highlight quads with their page (marks are added in phase 6a). */
function rotateMarks(p: Y.Map<unknown>, turn: (x: number, y: number) => [number, number]) {
  const marks = p.get("marks") as Y.Array<Y.Map<unknown>> | undefined;
  marks?.forEach((m) => {
    const q = (m.get("quads") as number[]).slice();
    for (let k = 0; k + 1 < q.length; k += 2) [q[k], q[k + 1]] = turn(q[k], q[k + 1]);
    m.set("quads", q);
  });
}

/** A page showing a PDF page or image; no ruling over it. */
function bgPage({ bg, size, rotate }: { bg: Bg; size: [number, number]; rotate?: number }) {
  const p = newPage("blank");
  p.set("bg", { ...bg });
  p.set("w", size[0]);
  p.set("h", size[1]);
  if (rotate) p.set("rotate", rotate);
  return p;
}

function newPage(template: string): Y.Map<unknown> {
  const p = new Y.Map<unknown>();
  p.set("id", crypto.randomUUID());
  p.set("template", template);
  p.set("strokes", new Y.Array<YStroke>());
  return p;
}

function withNewId(p: Y.Map<unknown>): Y.Map<unknown> {
  p.set("id", crypto.randomUUID());
  return p;
}

/** New ids for a page's objects; the page must already be in the doc (prelim types can't be walked). */
function renewItemIds(p: Y.Map<unknown>) {
  (p.get("items") as Y.Array<Y.Map<unknown>> | undefined)?.forEach((m) => m.set("id", crypto.randomUUID()));
}

export function toY(s: Stroke): YStroke {
  const m = new Y.Map<unknown>();
  m.set("id", s.id);
  m.set("brush", s.brush);
  m.set("color", s.color);
  m.set("size", s.size);
  m.set("pressure", s.pressure);
  m.set("points", pointBlob(s.points));
  if (s.seed !== undefined) m.set("seed", s.seed);
  if (s.skip) m.set("skip", s.skip);
  if (s.layer !== undefined) m.set("layer", s.layer);
  if (s.opacity !== undefined && s.opacity !== 1) m.set("opacity", s.opacity);
  if (s.shape) m.set("shape", JSON.stringify(s.shape));
  return m;
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);

function readShape(v: unknown): ShapeSpec | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const o = JSON.parse(v);
    return o && typeof o === "object" && typeof o.kind === "string" ? o : undefined;
  } catch {
    return undefined;
  }
}

/** A stroke's stored points as numbers. */
export function readPoints(m: YStroke): number[] {
  const raw = m.get("points") as Uint8Array;
  // Copy: a Uint8Array from Yjs may sit at an offset that isn't 4-byte aligned.
  return Array.from(new Float32Array(raw.slice().buffer));
}

const pointBlob = (points: number[]) => new Uint8Array(Float32Array.from(points).buffer);

function offsetPoints(points: number[], dx: number, dy: number): number[] {
  const out = points.slice();
  for (let i = 0; i < out.length; i += POINT_STRIDE) {
    out[i] += dx;
    out[i + 1] += dy;
  }
  return out;
}

/** Rebuilds a stroke and its stamps from stored input points. */
export function fromY(m: YStroke): Stroke {
  const points = readPoints(m);
  const brush = String(m.get("brush") ?? "pen");
  const p = m.get("pressure");
  const shape = readShape(m.get("shape"));
  return buildStroke({
    id: String(m.get("id")),
    brush,
    def: m.doc ? brushOf(m.doc, brush) : Object.hasOwn(LEGACY, brush) ? LEGACY[brush as keyof typeof LEGACY] : LEGACY.pen,
    color: String(m.get("color") ?? "#22282A"),
    seed: typeof m.get("seed") === "string" ? (m.get("seed") as string) : undefined,
    skip: m.has("skip") ? Math.max(0, Math.min(MAX_STAMPS_PER_STROKE, Number(m.get("skip")) || 0)) : undefined,
    size: Number(m.get("size")) || 4,
    pressure: isPressureSpec(p) ? p : { kind: "exp", k: 0 },
    points,
    ...(typeof m.get("layer") === "string" ? { layer: m.get("layer") as string } : {}),
    ...(m.has("opacity") ? { opacity: clamp01(Number(m.get("opacity"))) } : {}),
    ...(shape ? { shape } : {}),
  });
}

/** Brush snapshots: hash → BrushDef JSON. Not undo-tracked: a snapshot outliving its strokes is harmless. */
const brushes = (doc: Y.Doc) => doc.getMap<string>("brushes");

/** Pages copied out of a note with the brush snapshots they need. */
export interface PageExport {
  pages: Y.Map<unknown>[];
  brushes: Record<string, string>;
  /** Container entries (PDFs, images) the pages' backgrounds need. */
  assets: string[];
}

/** Images (sha-256 names) used by the note's brush snapshots: what a saved note must carry. */
export function noteAssets(doc: Y.Doc): string[] {
  const out = new Set<string>();
  for (const key of brushes(doc).keys()) {
    const d = brushOf(doc, key);
    for (const sha of [d.tip.image, d.grain.image]) if (sha) out.add(sha);
  }
  return [...out];
}

/** Resolves a stroke's brush key: v0.3 id → legacy brush; hash → its snapshot; missing or corrupt → legacy pen. */
export function brushOf(doc: Y.Doc, key: string): BrushDef {
  if (Object.hasOwn(LEGACY, key)) return LEGACY[key as keyof typeof LEGACY];
  const json = brushes(doc).get(key);
  if (typeof json !== "string") return LEGACY.pen;
  try {
    return normalize(JSON.parse(json)) ?? LEGACY.pen;
  } catch {
    return LEGACY.pen;
  }
}

/** Stores a snapshot of `def` in the note if it isn't there yet, and returns its key. Call inside the stroke's transaction. */
export function useBrush(doc: Y.Doc, def: BrushDef): string {
  const key = brushHash(def);
  const map = brushes(doc);
  // A stored snapshot must hash to its key: a note can't pre-seed a built-in's key with other content.
  if (!map.has(key) || brushHash(brushOf(doc, key)) !== key) map.set(key, JSON.stringify(def));
  return key;
}
