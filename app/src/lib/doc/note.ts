import * as Y from "yjs";
import { MAX_STAMPS_PER_STROKE, brushHash, normalize, type BrushDef } from "../brush/def";
import { LEGACY } from "../brush/defaults";
import { isPressureSpec, type PressureSpec } from "../ink/pressure";
import { buildStroke, type Stroke } from "../ink/stroke";
import { DEFAULT_SETUP, readSetup, type Setup } from "./paper";

/** Transaction origin for edits made on this device; only these are undoable. */
export const LOCAL = Symbol("local");
/** Origin for loading a saved file: not an edit, so neither undoable nor dirtying. */
export const LOAD = Symbol("load");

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

  addPage(at: number, template = this.setup.template) {
    this.step(() => this.pages.insert(at, [newPage(template)]));
  }

  duplicatePage(i: number) {
    this.step(() => this.pages.insert(i + 1, [withNewId(this.pages.get(i).clone())]));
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
    return { pages, brushes: used };
  }

  insertPages(at: number, exp: PageExport) {
    this.step(() => {
      const map = brushes(this.ydoc);
      for (const [key, json] of Object.entries(exp.brushes)) if (!map.has(key)) map.set(key, json);
      this.pages.insert(at, exp.pages.map(withNewId));
    });
  }

  private step(fn: () => void) {
    this.undo.stopCapturing();
    this.ydoc.transact(fn, LOCAL);
    this.undo.stopCapturing();
  }

  static create(): NoteDoc {
    return new NoteDoc();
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

  strokes(page = 0): Y.Array<YStroke> {
    return this.pages.get(page).get("strokes") as Y.Array<YStroke>;
  }

  encode(): Uint8Array {
    return Y.encodeStateAsUpdate(this.ydoc);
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

export function toY(s: Stroke): YStroke {
  const m = new Y.Map<unknown>();
  m.set("id", s.id);
  m.set("brush", s.brush);
  m.set("color", s.color);
  m.set("size", s.size);
  m.set("pressure", s.pressure);
  m.set("points", new Uint8Array(Float32Array.from(s.points).buffer));
  if (s.seed !== undefined) m.set("seed", s.seed);
  if (s.skip) m.set("skip", s.skip);
  return m;
}

/** Rebuilds a stroke and its stamps from stored input points. */
export function fromY(m: YStroke): Stroke {
  const raw = m.get("points") as Uint8Array;
  // Copy: a Uint8Array from Yjs may sit at an offset that isn't 4-byte aligned.
  const points = Array.from(new Float32Array(raw.slice().buffer));
  const brush = String(m.get("brush") ?? "pen");
  const p = m.get("pressure");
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
  });
}

/** Brush snapshots: hash → BrushDef JSON. Not undo-tracked: a snapshot outliving its strokes is harmless. */
const brushes = (doc: Y.Doc) => doc.getMap<string>("brushes");

/** Pages copied out of a note with the brush snapshots they need. */
export interface PageExport {
  pages: Y.Map<unknown>[];
  brushes: Record<string, string>;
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

/** Resolves a stroke's brush key: v0.3 id → legacy brush; hash → its snapshot; missing or corrupt → legacy pen. */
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
