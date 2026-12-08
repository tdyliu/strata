import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BRUSHES, StampEmitter } from "../ink/brushes";
import { compile, DEFAULT_PRESSURE } from "../ink/pressure";
import type { Stroke } from "../ink/stroke";
import { LOCAL, NoteDoc, fromY, toY } from "./note";

function stroke(id: string, x0 = 0): Stroke {
  const points: number[] = [];
  const e = new StampEmitter(BRUSHES.pen, 4, compile(DEFAULT_PRESSURE));
  for (let i = 0; i < 20; i++) {
    const p = [x0 + i * 3.25, Math.sin(i) * 10, 0.2 + i / 40, 10, -5, i * 4];
    points.push(...p);
    e.add(p[0], p[1], p[2], p[3], p[4]);
  }
  return { id, brush: "pen", color: "#2450A8", size: 4, pressure: DEFAULT_PRESSURE, points, stamps: e.stamps, count: e.count, bbox: e.bbox };
}

const ids = (d: NoteDoc) => d.strokes().map((m) => m.get("id")).join("");

function add(d: NoteDoc, s: Stroke) {
  d.undo.stopCapturing();
  d.ydoc.transact(() => d.strokes().push([toY(s)]), LOCAL);
}

describe("NoteDoc", () => {
  it("starts with one empty page", () => {
    const d = NoteDoc.create();
    expect(d.pageIds).toHaveLength(1);
    expect(d.strokes().length).toBe(0);
  });

  it("stroke survives toY/fromY with identical stamps", () => {
    const s = stroke("a");
    const d = NoteDoc.create();
    add(d, s);
    const back = fromY(d.strokes().get(0));
    expect(back.points).toEqual(Array.from(Float32Array.from(s.points)));
    expect(back.count).toBe(s.count);
    for (let i = 0; i < s.count * 4; i++) expect(back.stamps[i]).toBeCloseTo(s.stamps[i], 3);
    expect({ ...back, points: 0, stamps: 0, bbox: 0, count: 0 }).toEqual({ ...s, points: 0, stamps: 0, bbox: 0, count: 0 });
  });

  it("encode/load round-trips pages and strokes, without undo history or dirtiness", () => {
    const d = NoteDoc.create();
    add(d, stroke("a"));
    add(d, stroke("b", 50));
    const e = NoteDoc.load(d.encode());
    expect(e.pageIds).toEqual(d.pageIds);
    expect(ids(e)).toBe("ab");
    expect(e.undo.undoStack).toHaveLength(0);
  });

  it("undo of an erase restores z-order; each stopCapturing starts a step", () => {
    const d = NoteDoc.create();
    for (const id of "abcd") add(d, stroke(id));
    d.undo.stopCapturing();
    // One erase gesture removing c then a, in separate transactions.
    d.ydoc.transact(() => d.strokes().delete(2, 1), LOCAL);
    d.ydoc.transact(() => d.strokes().delete(0, 1), LOCAL);
    expect(ids(d)).toBe("bd");
    d.undo.undo();
    expect(ids(d)).toBe("abcd");
    d.undo.undo();
    expect(ids(d)).toBe("abc");
    d.undo.redo();
    d.undo.redo();
    expect(ids(d)).toBe("bd");
  });

  it("concurrent edits from two copies merge", () => {
    const a = NoteDoc.create();
    const b = NoteDoc.load(a.encode());
    add(a, stroke("x"));
    add(b, stroke("y"));
    Y.applyUpdate(a.ydoc, b.encode());
    Y.applyUpdate(b.ydoc, a.encode());
    expect(ids(a)).toBe(ids(b));
    expect(ids(a).split("").sort().join("")).toBe("xy");
  });

  it("a snapshot rebuilds the past after later erases", () => {
    const d = NoteDoc.create();
    add(d, stroke("a"));
    add(d, stroke("b"));
    const snap = d.snapshot();
    d.ydoc.transact(() => d.strokes().delete(0, 2), LOCAL);
    const past = Y.createDocFromSnapshot(d.ydoc, Y.decodeSnapshot(snap));
    const strokes = (past.getArray<Y.Map<unknown>>("pages").get(0).get("strokes") as Y.Array<Y.Map<unknown>>).map((m) => m.get("id"));
    expect(strokes.join("")).toBe("ab");
  });
});
