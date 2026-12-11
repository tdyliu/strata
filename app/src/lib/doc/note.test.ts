import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { brushHash, normalize, type BrushDef } from "../brush/def";
import { LEGACY, REDACTION_MARKER } from "../brush/defaults";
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

describe("layers and stroke ops", () => {
  const layerIds = (d: NoteDoc) => d.layers(0).map((l) => l.id);
  const blob = (d: NoteDoc, i = 0) => Array.from(d.strokes().get(i).get("points") as Uint8Array);

  it("addLayer is one step, and undo leaves no layers key", () => {
    const d = NoteDoc.create();
    const id = d.addLayer(0);
    expect(layerIds(d)).toEqual(["base", id]);
    expect(d.layers(0)[1].name).toBe("Layer 2");
    d.undo.undo();
    expect(d.pages.get(0).has("layers")).toBe(false);
    expect(layerIds(d)).toEqual(["base"]);
  });

  it("deleteLayer removes only its strokes and undo restores them; the last layer stays", () => {
    const d = NoteDoc.create();
    const top = d.addLayer(0);
    add(d, stroke("a"));
    add(d, { ...stroke("b"), layer: top });
    d.deleteLayer(0, top);
    expect(ids(d)).toBe("a");
    expect(layerIds(d)).toEqual(["base"]);
    d.undo.undo();
    expect(ids(d)).toBe("ab");
    d.deleteLayer(0, "base");
    d.deleteLayer(0, top);
    expect(d.layers(0)).toHaveLength(1);
  });

  it("setLayer and moveLayer edit metadata", () => {
    const d = NoteDoc.create();
    const top = d.addLayer(0);
    d.setLayer(0, top, { hidden: true, opacity: 0.5, name: "Ink" });
    expect(d.layers(0)[1]).toMatchObject({ id: top, hidden: true, opacity: 0.5, name: "Ink" });
    d.moveLayer(0, 1, 0);
    expect(layerIds(d)).toEqual([top, "base"]);
    d.undo.undo();
    expect(layerIds(d)).toEqual(["base", top]);
  });

  it("moveToLayer is one undo step", () => {
    const d = NoteDoc.create();
    const top = d.addLayer(0);
    add(d, stroke("a"));
    add(d, stroke("b"));
    d.moveToLayer(0, ["a", "b"], top);
    expect(d.strokes().map((m) => m.get("layer"))).toEqual([top, top]);
    d.undo.undo();
    expect(d.strokes().map((m) => m.get("layer"))).toEqual([undefined, undefined]);
  });

  it("deleteStrokes and duplicateStrokes", () => {
    const d = NoteDoc.create();
    add(d, stroke("a"));
    add(d, stroke("b"));
    add(d, stroke("c"));
    const made = d.duplicateStrokes(0, ["a", "b"], 10, 5);
    expect(made).toHaveLength(2);
    const arr = d.strokes().toArray();
    expect(arr.map((m) => m.get("id")).slice(0, 2)).toEqual(["a", "b"]);
    expect(arr[2].get("id")).toBe(made[0]);
    expect(arr[4].get("id")).toBe("c");
    const p0 = fromY(arr[0]).points;
    const p2 = fromY(arr[2]).points;
    expect(p2[0]).toBeCloseTo(p0[0] + 10);
    expect(p2[1]).toBeCloseTo(p0[1] + 5);
    expect(p2[2]).toBe(p0[2]);
    d.deleteStrokes(0, ["b", made[1]]);
    expect(d.strokes().map((m) => m.get("id"))).toEqual(["a", made[0], "c"]);
  });

  it("rewriteStrokes then undo restores the points byte for byte", () => {
    const d = NoteDoc.create();
    add(d, stroke("a"));
    const before = blob(d);
    const pts = fromY(d.strokes().get(0)).points.map((v, i) => (i % 6 < 2 ? v * 2 : v));
    d.rewriteStrokes(0, [{ id: "a", points: pts, size: 8, shape: { kind: "line", a: [0, 0], b: [1, 1] } }]);
    expect(fromY(d.strokes().get(0)).size).toBe(8);
    expect(fromY(d.strokes().get(0)).shape).toEqual({ kind: "line", a: [0, 0], b: [1, 1] });
    d.undo.undo();
    expect(blob(d)).toEqual(before);
    expect(fromY(d.strokes().get(0)).shape).toBeUndefined();
  });

  it("rehome moves strokes to another page and offsets them, one step", () => {
    const d = NoteDoc.create();
    d.addPage(1);
    add(d, stroke("a"));
    const x0 = fromY(d.strokes(0).get(0)).points[0];
    d.rehome(0, 1, ["a"], 0, -100);
    expect(d.strokes(0).length).toBe(0);
    expect(d.strokes(1).get(0).get("id")).toBe("a");
    expect(fromY(d.strokes(1).get(0)).points[0]).toBeCloseTo(x0);
    d.undo.undo();
    expect(d.strokes(0).length).toBe(1);
    expect(d.strokes(1).length).toBe(0);
  });

  it("opacity and layer round-trip; a v0.4 stroke has neither", () => {
    const d = NoteDoc.create();
    add(d, stroke("old"));
    add(d, { ...stroke("new"), layer: "x", opacity: 0.4 });
    const back = NoteDoc.load(d.encode());
    const [o, n] = back.strokes().toArray();
    expect(o.has("layer")).toBe(false);
    expect(o.has("opacity")).toBe(false);
    expect(fromY(n).layer).toBe("x");
    expect(fromY(n).opacity).toBeCloseTo(0.4);
  });

  it("a corrupt shape is dropped", () => {
    const d = NoteDoc.create();
    add(d, stroke("a"));
    d.ydoc.transact(() => d.strokes().get(0).set("shape", "{bad"), LOCAL);
    expect(fromY(d.strokes().get(0)).shape).toBeUndefined();
  });
});

describe("group", () => {
  it("joins nested steps into one undo step", () => {
    const d = NoteDoc.create();
    add(d, stroke("a"));
    d.addPage(1);
    d.group(() => {
      const pts = fromY(d.strokes().get(0)).points.map((v, i) => (i % 6 === 0 ? v + 5 : v));
      d.rewriteStrokes(0, [{ id: "a", points: pts }]);
      d.rehome(0, 1, ["a"], 0, -10);
    });
    expect(d.strokes(1).length).toBe(1);
    d.undo.undo();
    expect(d.strokes(0).length).toBe(1);
    expect(d.strokes(1).length).toBe(0);
    expect(fromY(d.strokes(0).get(0)).points[0]).toBeCloseTo(stroke("a").points[0]);
  });
});

describe("NoteDoc.create", () => {
  it("takes a template for the note and its first page", () => {
    const d = NoteDoc.create({ template: "grid" });
    expect(d.setup.template).toBe("grid");
    expect(d.pages.get(0).get("template")).toBe("grid");
    expect(d.undo.canUndo()).toBe(false);
  });
});

describe("page backgrounds", () => {
  const bg = { kind: "pdf" as const, asset: "a".repeat(64), index: 0 };

  it("addPage after a sized page copies its size not its bg", () => {
    const d = NoteDoc.create();
    d.setPageBg([0], bg, [612, 792]);
    d.addPage(1);
    const p = d.pages.get(1);
    expect([p.get("w"), p.get("h"), p.get("bg")]).toEqual([612, 792, undefined]);
  });

  it("setPageBg is one undo step", () => {
    const d = NoteDoc.create();
    d.setPageBg([0], bg, [612, 792]);
    expect(d.pages.get(0).get("bg")).toEqual(bg);
    d.undo.undo();
    expect(d.pages.get(0).get("bg")).toBeUndefined();
    expect(d.pages.get(0).get("w")).toBeUndefined();
  });

  it("addPagesWithBg inserts sized background pages", () => {
    const d = NoteDoc.create();
    d.addPagesWithBg(1, [
      { bg, size: [612, 792] },
      { bg: { ...bg, index: 1 }, size: [792, 612] },
    ]);
    expect(d.pages.length).toBe(3);
    expect(d.pages.get(2).get("bg")).toEqual({ ...bg, index: 1 });
    expect(d.pages.get(2).get("w")).toBe(792);
  });
});

describe("addStrokes and redaction", () => {
  const mk = (def: BrushDef) => buildStroke({ id: "x", brush: "", def, color: "#000000", size: 4, pressure: DEFAULT_PRESSURE, points: [0, 0, 0.5, 0, 0, 0, 10, 10, 0.5, 0, 0, 8] });

  it("addStrokes is one undo step and returns ids", () => {
    const d = NoteDoc.create();
    const ids = d.addStrokes(0, [mk(LEGACY.pen), mk(LEGACY.pen)]);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    expect(d.strokes(0).toArray().map((m) => m.get("id"))).toEqual(ids);
    d.undo.undo();
    expect(d.strokes(0).length).toBe(0);
  });

  it("hasRedaction", () => {
    const d = NoteDoc.create();
    d.addPage(1);
    d.addStrokes(0, [mk(LEGACY.pen)]);
    expect(d.hasRedaction()).toBe(false);
    d.addStrokes(1, [mk(REDACTION_MARKER)]);
    expect(d.hasRedaction()).toBe(true);
  });
});

describe("moving pages between notes", () => {
  const bg = { kind: "pdf" as const, asset: "d".repeat(64), index: 3 };

  it("exportPages lists bg asset names", () => {
    const d = NoteDoc.create(undefined, [{ bg, size: [816, 1056] }]);
    d.addPage(1);
    expect(d.exportPages([0, 1]).assets).toEqual([`assets/${"d".repeat(64)}.pdf`]);
  });

  it("insertPages keeps bg, size and rotate", () => {
    const a = NoteDoc.create(undefined, [{ bg, size: [816, 1056], rotate: 90 }]);
    const b = NoteDoc.create();
    b.insertPages(1, a.exportPages([0]));
    const p = b.pages.get(1);
    expect([p.get("bg"), p.get("w"), p.get("h"), p.get("rotate")]).toEqual([bg, 816, 1056, 90]);
  });
});

describe("rotatePages", () => {
  function sized(w: number, h: number) {
    const d = NoteDoc.create();
    d.setPageBg([0], { kind: "image", asset: "b".repeat(64) }, [w, h]);
    return d;
  }
  const pts = (d: NoteDoc) => Array.from(new Float32Array((d.strokes().get(0).get("points") as Uint8Array).slice().buffer));

  it("rotate clockwise moves (10, 20) on 100x200 to (180, 10)", () => {
    const d = sized(100, 200);
    add(d, buildStroke({ id: "s", brush: "pen", def: LEGACY.pen, color: "#000000", size: 4, pressure: DEFAULT_PRESSURE, points: [10, 20, 0.5, 0, 0, 0] }));
    d.rotatePages([0], 1);
    expect(pts(d).slice(0, 2)).toEqual([180, 10]);
    expect(d.pages.get(0).get("rotate")).toBe(90);
  });

  it("four clockwise turns restore points within float32 precision", () => {
    const d = sized(612, 792);
    add(d, stroke("a"));
    const before = pts(d);
    for (let i = 0; i < 4; i++) d.rotatePages([0], 1);
    pts(d).forEach((v, i) => expect(Math.abs(v - before[i])).toBeLessThan(1e-3));
    expect(d.pages.get(0).get("rotate")).toBe(0);
  });

  it("is one undo step and undo restores rotate and points", () => {
    const d = sized(100, 200);
    add(d, stroke("a"));
    const before = pts(d);
    d.undo.stopCapturing();
    d.rotatePages([0], -1);
    expect(d.pages.get(0).get("rotate")).toBe(270);
    d.undo.undo();
    expect(d.pages.get(0).get("rotate") ?? 0).toBe(0);
    expect(pts(d)).toEqual(before);
  });

  it("pins the size of an unsized page", () => {
    const d = NoteDoc.create();
    d.rotatePages([0], 1);
    expect([d.pages.get(0).get("w"), d.pages.get(0).get("h")]).toEqual([794, 1123]);
  });
});

describe("remote updates", () => {
  const mk = () => buildStroke({ id: "x", brush: "", def: LEGACY.pen, color: "#000000", size: 4, pressure: DEFAULT_PRESSURE, points: [0, 0, 0.5, 0, 0, 0, 10, 10, 0.5, 0, 0, 8] });

  it("applyRemote adds strokes and Ctrl+Z does not undo them", () => {
    const here = NoteDoc.create();
    const there = NoteDoc.load(here.encode());
    here.addStrokes(0, [mk()]);
    there.addStrokes(0, [mk(), mk()]);
    here.applyRemote(Y.encodeStateAsUpdate(there.ydoc, here.stateVector()));
    expect(here.strokes(0).length).toBe(3);
    here.undo.undo();
    expect(here.strokes(0).length).toBe(2); // only the local stroke went
    expect(here.undo.canUndo()).toBe(false);
  });

  it("stateVector matches Yjs", () => {
    const d = NoteDoc.create();
    expect([...d.stateVector()]).toEqual([...Y.encodeStateVector(d.ydoc)]);
  });
});

describe("Pages and Canvas", () => {
  const line = (id: string, x0: number, y0: number, x1: number, y1: number): Stroke =>
    buildStroke({ id, brush: "pen", def: LEGACY.pen, color: "#000000", size: 2, pressure: DEFAULT_PRESSURE, points: [x0, y0, 0.5, 0, 0, 0, x1, y1, 0.5, 0, 0, 1] });
  const ys = (d: NoteDoc, page: number) => d.strokes(page).toArray().flatMap((m) => fromY(m).points.filter((_, i) => i % 6 === 1));

  it("toCanvas stacks every page's ink onto one canvas", () => {
    const d = NoteDoc.create({ paper: "a4" });
    d.addPage(1);
    d.addStrokes(0, [line("a", 10, 10, 50, 50)]);
    d.addStrokes(1, [line("b", 10, 10, 50, 50)]);
    expect(d.toCanvas()).toEqual({ ok: true });
    expect(d.pages.length).toBe(1);
    expect(d.setup.paper).toBe("infinite");
    expect(d.strokes(0).length).toBe(2);
    expect(Math.min(...fromY(d.strokes(0).get(1)).points.filter((_, i) => i % 6 === 1))).toBeGreaterThanOrEqual(1123);
    d.undo.undo();
    expect(d.pages.length).toBe(2);
    expect(d.setup.paper).toBe("a4");
  });

  it("toCanvas refuses notes with PDF pages and changes nothing", () => {
    const d = NoteDoc.create({ paper: "a4" });
    d.setPageBg([0], { kind: "pdf", asset: "a".repeat(64), index: 0 }, [612, 792]);
    const before = d.encode().length;
    const r = d.toCanvas();
    expect(r.ok).toBe(false);
    expect(d.setup.paper).toBe("a4");
    expect(d.encode().length).toBe(before);
  });

  it("toPages fits one page around the ink, with margins", () => {
    const d = NoteDoc.create({ paper: "infinite" });
    d.addStrokes(0, [line("a", -100, 50, 900, 2000)]);
    d.toPages();
    const s = d.setup;
    expect(s.paper).toBe("custom");
    expect(s.w).toBeGreaterThanOrEqual(1096);
    expect(s.h).toBeGreaterThanOrEqual(2046);
    const pts = fromY(d.strokes(0).get(0)).points;
    for (let i = 0; i < pts.length; i += 6) {
      expect(pts[i]).toBeGreaterThanOrEqual(0);
      expect(pts[i]).toBeLessThanOrEqual(s.w);
      expect(pts[i + 1]).toBeGreaterThanOrEqual(0);
      expect(pts[i + 1]).toBeLessThanOrEqual(s.h);
    }
    expect(Math.min(...ys(d, 0))).toBeCloseTo(48, 3);
    d.undo.undo();
    expect(d.setup.paper).toBe("infinite");
  });
});
