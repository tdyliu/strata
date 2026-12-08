import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { brushHash, normalize } from "../brush/def";
import { LEGACY } from "../brush/defaults";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { STAMP_STRIDE } from "../brush/emitter";
import { buildStroke, type Stroke } from "../ink/stroke";
import { LOCAL, NoteDoc, brushOf, fromY, toY, useBrush } from "./note";

function stroke(id: string, x0 = 0, brush = "pen", def = LEGACY.pen): Stroke {
  const points: number[] = [];
  for (let i = 0; i < 20; i++) points.push(x0 + i * 3.25, Math.sin(i) * 10, 0.2 + i / 40, 10, -5, i * 4);
  return buildStroke({ id, brush, def, color: "#2450A8", size: 4, pressure: DEFAULT_PRESSURE, points });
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
    for (let i = 0; i < s.count * STAMP_STRIDE; i++) expect(back.stamps[i]).toBeCloseTo(s.stamps[i], 3);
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

describe("pages", () => {
  const tpl = (d: NoteDoc) => d.pages.map((p) => p.get("template")).join(",");

  it("new notes are A4; files from before page setup read as an infinite canvas", () => {
    const d = NoteDoc.create();
    expect(d.setup.paper).toBe("a4");
    expect(d.undo.canUndo()).toBe(false);
    const legacy = new Y.Doc({ gc: false });
    legacy.getArray("pages").push([new Y.Map()]);
    expect(NoteDoc.load(Y.encodeStateAsUpdate(legacy)).setup.paper).toBe("infinite");
  });

  it("adds, duplicates, moves and deletes pages, each one undo step", () => {
    const d = NoteDoc.create();
    add(d, stroke("a"));
    d.addPage(1, "lined");
    d.addPage(2, "dots");
    expect(tpl(d)).toBe("blank,lined,dots");
    d.duplicatePage(0);
    expect(d.pages.length).toBe(4);
    expect(d.strokes(1).get(0).get("id")).toBe("a");
    expect(d.pageIds[1]).not.toBe(d.pageIds[0]);
    const moved = d.pageIds[3];
    d.movePage(3, 0);
    expect(d.pageIds[0]).toBe(moved);
    expect(tpl(d)).toBe("dots,blank,blank,lined");
    d.deletePages([0, 2]);
    expect(tpl(d)).toBe("blank,lined");
    d.undo.undo();
    expect(tpl(d)).toBe("dots,blank,blank,lined");
    d.undo.undo();
    expect(tpl(d)).toBe("blank,blank,lined,dots");
  });

  it("never deletes the last page", () => {
    const d = NoteDoc.create();
    d.deletePages([0]);
    expect(d.pages.length).toBe(1);
  });

  it("setup changes are undoable and template can apply to every page", () => {
    const d = NoteDoc.create();
    d.addPage(1);
    d.setSetup({ paper: "letter", template: "grid" }, true);
    expect(d.setup.paper).toBe("letter");
    expect(tpl(d)).toBe("grid,grid");
    d.undo.undo();
    expect(d.setup.paper).toBe("a4");
    expect(tpl(d)).toBe("blank,blank");
  });

  it("copies pages between notes", () => {
    const a = NoteDoc.create();
    add(a, stroke("s"));
    const b = NoteDoc.create();
    b.insertPages(1, a.exportPages([0]));
    expect(b.pages.length).toBe(2);
    expect(b.strokes(1).get(0).get("id")).toBe("s");
  });

  it("v0.3 brush ids resolve to the legacy brushes", () => {
    const d = NoteDoc.create();
    add(d, stroke("a", 0, "pencil", LEGACY.pencil));
    expect(fromY(d.strokes().get(0)).def).toEqual(LEGACY.pencil);
  });

  it("a missing or corrupt brush snapshot draws as the legacy pen", () => {
    const d = NoteDoc.create();
    add(d, stroke("a", 0, "deadbeefdeadbeef"));
    d.ydoc.getMap("brushes").set("0123456789abcdef", "{not json");
    add(d, stroke("b", 0, "0123456789abcdef"));
    expect(fromY(d.strokes().get(0)).def).toEqual(LEGACY.pen);
    expect(fromY(d.strokes().get(1)).def).toEqual(LEGACY.pen);
    expect(brushOf(d.ydoc, "0123456789abcdef")).toEqual(LEGACY.pen);
  });

  it("useBrush stores one snapshot per brush and strokes read it back", () => {
    const d = NoteDoc.create();
    const def = normalize({ v: 1, name: "Fountain", angle: { deg: 40 }, tip: { roundness: 0.25 } })!;
    const key = useBrush(d.ydoc, def);
    expect(useBrush(d.ydoc, def)).toBe(key);
    expect(key).toBe(brushHash(def));
    expect(d.ydoc.getMap("brushes").size).toBe(1);
    add(d, stroke("a", 0, key, def));
    const back = fromY(d.strokes().get(0));
    expect(back.brush).toBe(key);
    expect(back.def).toEqual(def);
  });

  it("pages moved to another note keep their brush snapshots", () => {
    const a = NoteDoc.create();
    const def = normalize({ v: 1, name: "Airbrush", tip: { hardness: 0 }, buildup: true })!;
    const key = useBrush(a.ydoc, def);
    add(a, stroke("s", 0, key, def));
    const b = NoteDoc.create();
    b.insertPages(1, a.exportPages([0]));
    expect(fromY(b.strokes(1).get(0)).def).toEqual(def);
  });

  it("a brush key from Object.prototype reads as the legacy pen", () => {
    const d = NoteDoc.create();
    for (const k of ["constructor", "toString", "__proto__"]) {
      expect(brushOf(d.ydoc, k)).toEqual(LEGACY.pen);
      add(d, stroke(k, 0, k));
    }
    expect(() => d.strokes().toArray().map(fromY)).not.toThrow();
  });

  it("useBrush replaces a snapshot whose content doesn't match its key", () => {
    const d = NoteDoc.create();
    const def = normalize({ v: 1, name: "Fineliner" })!;
    d.ydoc.getMap("brushes").set(brushHash(def), JSON.stringify(normalize({ v: 1, name: "Trap", eraser: "partial" })));
    const key = useBrush(d.ydoc, def);
    expect(brushOf(d.ydoc, key)).toEqual(def);
  });

  it("a stroke's seed and skip survive toY/fromY", () => {
    const d = NoteDoc.create();
    const s = { ...stroke("piece"), seed: "orig", skip: 7 };
    add(d, buildStroke(s));
    const back = fromY(d.strokes().get(0));
    expect([back.seed, back.skip]).toEqual(["orig", 7]);
    expect(Array.from(back.stamps.slice(0, 60))).toEqual(Array.from(buildStroke({ ...s, points: back.points }).stamps.slice(0, 60)));
  });

  it("restyle changes several strokes in one undo step", () => {
    const d = NoteDoc.create();
    add(d, stroke("a"));
    add(d, stroke("b", 50));
    d.undo.stopCapturing();
    d.restyle(0, ["a", "b"], { color: "#FF0000" });
    expect(d.strokes().toArray().map((m) => m.get("color"))).toEqual(["#FF0000", "#FF0000"]);
    d.undo.undo();
    expect(d.strokes().toArray().map((m) => m.get("color"))).toEqual(["#2450A8", "#2450A8"]);
  });
});
