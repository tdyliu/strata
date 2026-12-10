import { describe, expect, it } from "vitest";
import { NoteDoc } from "./note";
import { hitItem, itemCorners, readItem, type Item, type TextStyle } from "./items";
import { objectsFixture } from "./fixtures";

const style: TextStyle = { font: "sans", size: 16, color: "#112233", align: "left", bold: false, italic: true };
const base = { x: 50, y: 60, w: 40, h: 30, rot: 0, opacity: 1 };

function one(d: NoteDoc, page = 0): Item {
  return readItem(d.items(page).get(0));
}

describe("items", () => {
  it("addItem then readItem round-trips each built-in kind", () => {
    const d = NoteDoc.create();
    const t = d.addItem(0, { ...base, kind: "text", text: "Hello", style, layer: "base" });
    const i = d.addItem(0, { ...base, kind: "image", asset: "a".repeat(64), ext: "jpg", crop: [1, 2, 3, 4] });
    const s = d.addItem(0, { ...base, kind: "sticky", text: "note", color: "#FFE58A", open: false, style });
    const all = d.items(0).toArray().map(readItem);
    expect(all.map((x) => x.id)).toEqual([t, i, s]);
    expect(all[0]).toEqual({ ...base, id: t, kind: "text", text: "Hello", style, layer: "base" });
    expect(all[1]).toEqual({ ...base, id: i, kind: "image", asset: "a".repeat(64), ext: "jpg", crop: [1, 2, 3, 4] });
    expect(all[2]).toEqual({ ...base, id: s, kind: "sticky", text: "note", color: "#FFE58A", open: false, style });
  });

  it("itemCorners rotates about the centre", () => {
    const c = itemCorners({ x: 0, y: 0, w: 20, h: 10, rot: 90 });
    const want = [[5, -10], [5, 10], [-5, 10], [-5, -10]];
    c.forEach((p, k) => p.forEach((v, j) => expect(Math.abs(v - want[k][j])).toBeLessThan(1e-6)));
  });

  it("addItem/updateItems/deleteItems/setItemText are one undo step each", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, { ...base, kind: "text", text: "a", style });
    d.updateItems(0, [{ id, patch: { x: 99, rot: 30 } }]);
    d.setItemText(0, id, "abc");
    expect(one(d)).toMatchObject({ x: 99, rot: 30, text: "abc" });
    d.undo.undo();
    expect(one(d)).toMatchObject({ x: 99, text: "a" });
    d.undo.undo();
    expect(one(d)).toMatchObject({ x: 50, rot: 0 });
    d.undo.redo();
    d.undo.redo();
    d.deleteItems(0, [id]);
    expect(d.items(0).length).toBe(0);
    d.undo.undo();
    expect(one(d).id).toBe(id);
    d.undo.undo();
    d.undo.undo();
    d.undo.undo();
    expect(d.items(0).length).toBe(0);
  });

  it("duplicateItems offsets copies with new ids", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, { ...base, kind: "text", text: "a", style });
    const [c] = d.duplicateItems(0, [id], 5, 7);
    const copy = d.items(0).toArray().map(readItem).find((x) => x.id === c)!;
    expect(c).not.toBe(id);
    expect(copy).toMatchObject({ x: 55, y: 67, text: "a" });
  });

  it("itemsToLayer moves items but not stickies", () => {
    const d = NoteDoc.create();
    const t = d.addItem(0, { ...base, kind: "text", text: "a", style });
    const s = d.addItem(0, { ...base, kind: "sticky", text: "", color: "#FFE58A", open: true, style });
    d.itemsToLayer(0, [t, s], "top");
    const all = d.items(0).toArray().map(readItem);
    expect(all[0].layer).toBe("top");
    expect(all[1].layer).toBeUndefined();
  });

  it("deleteLayer removes its items", () => {
    const d = NoteDoc.create();
    const top = d.addLayer(0);
    d.addItem(0, { ...base, kind: "text", text: "keep", style });
    d.addItem(0, { ...base, kind: "text", text: "gone", style, layer: top });
    d.deleteLayer(0, top);
    expect(d.items(0).toArray().map((m) => readItem(m)).map((x) => (x as { text: string }).text)).toEqual(["keep"]);
  });

  it("rotatePages turns item centres and rot", () => {
    const d = NoteDoc.create();
    d.setPageBg([0], { kind: "image", asset: "b".repeat(64) }, [100, 200]);
    d.addItem(0, { ...base, x: 10, y: 20, kind: "text", text: "a", style });
    d.rotatePages([0], 1);
    expect(one(d)).toMatchObject({ x: 180, y: 10, rot: 90 });
    d.rotatePages([0], -1);
    expect(one(d)).toMatchObject({ x: 10, y: 20, rot: 0 });
  });

  it("duplicatePage copies items with new ids", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, { ...base, kind: "text", text: "a", style });
    d.duplicatePage(0);
    const copy = one(d, 1);
    expect(copy.id).not.toBe(id);
    expect((copy as { text: string }).text).toBe("a");
  });

  it("exportPages/insertPages carry items and image assets", () => {
    const d = NoteDoc.create();
    d.addItem(0, { ...base, kind: "image", asset: "c".repeat(64), ext: "png" });
    const exp = d.exportPages([0]);
    expect(exp.assets).toContain(`assets/${"c".repeat(64)}.png`);
    const e = NoteDoc.create();
    e.insertPages(1, exp);
    expect(readItem(e.items(1).get(0)).kind).toBe("image");
  });

  it("objectsFixture has an image, a text box and a sticky on a rotated page", () => {
    const { doc, files } = objectsFixture();
    const kinds = doc.items(0).toArray().map((m) => readItem(m).kind);
    expect(kinds).toEqual(["image", "text", "sticky"]);
    expect(doc.pages.get(0).get("rotate")).toBe(90);
    expect([...files.keys()].some((k) => k.startsWith("assets/"))).toBe(true);
  });
});

describe("hitItem", () => {
  it("tests the rotated box", () => {
    const it = { x: 0, y: 0, w: 40, h: 10, rot: 90 };
    expect(hitItem(it, 0, 18)).toBe(true);
    expect(hitItem(it, 18, 0)).toBe(false);
    expect(hitItem(it, 10, 0, [28, 28])).toBe(true);
  });
});
