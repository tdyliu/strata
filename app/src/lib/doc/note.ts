import * as Y from "yjs";
import { BRUSHES, StampEmitter, type BrushId } from "../ink/brushes";
import { compile, isPressureSpec, type PressureSpec } from "../ink/pressure";
import { POINT_STRIDE, type Stroke } from "../ink/stroke";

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

  private constructor(update?: Uint8Array) {
    if (update) Y.applyUpdate(this.ydoc, update, LOAD);
    if (this.pages.length === 0) this.ydoc.transact(() => this.pages.push([newPage()]), LOAD);
    // Each stroke or erase is one step: callers split steps with stopCapturing(), not by time.
    this.undo = new Y.UndoManager(this.pages, { trackedOrigins: new Set([LOCAL]), captureTimeout: 2 ** 31 });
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

function newPage(): Y.Map<unknown> {
  const p = new Y.Map<unknown>();
  p.set("id", crypto.randomUUID());
  p.set("strokes", new Y.Array<YStroke>());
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
  return m;
}

/** Rebuilds a stroke and its stamps from stored input points. */
export function fromY(m: YStroke): Stroke {
  const raw = m.get("points") as Uint8Array;
  // Copy: a Uint8Array from Yjs may sit at an offset that isn't 4-byte aligned.
  const points = Array.from(new Float32Array(raw.slice().buffer));
  const brushId = (m.get("brush") as BrushId) in BRUSHES ? (m.get("brush") as BrushId) : "pen";
  const p = m.get("pressure");
  const pressure: PressureSpec = isPressureSpec(p) ? p : { kind: "exp", k: 0 };
  const size = Number(m.get("size")) || 4;
  const e = new StampEmitter(BRUSHES[brushId], size, compile(pressure));
  for (let i = 0; i + POINT_STRIDE <= points.length; i += POINT_STRIDE) {
    e.add(points[i], points[i + 1], points[i + 2], points[i + 3], points[i + 4]);
  }
  return {
    id: String(m.get("id")),
    brush: brushId,
    color: String(m.get("color") ?? "#22282A"),
    size,
    pressure,
    points,
    stamps: e.stamps,
    count: e.count,
    bbox: e.bbox,
  };
}
