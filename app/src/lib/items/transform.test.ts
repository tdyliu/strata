import { describe, expect, it } from "vitest";
import { NoteDoc } from "../doc/note";
import { readItem, type Item } from "../doc/items";
import { scaleAbout, translate } from "../ink/select";
import { canEditText, itemEdits } from "./transform";
import "./builtins";
import { buildStroke } from "../ink/stroke";
import { LEGACY } from "../brush/defaults";
import { DEFAULT_PRESSURE } from "../ink/pressure";

const style = { font: "sans", size: 16, color: "#000000", align: "left", bold: false, italic: false } as const;
const text = (): Item => ({ id: "t", kind: "text", text: "hi", style, x: 10, y: 10, w: 100, h: 20, rot: 0, opacity: 1 });

describe("itemEdits", () => {
  it("scale 2 doubles w, h and text size", () => {
    const [e] = itemEdits([text()], scaleAbout(0, 0, 2, 2));
    expect(e.patch).toMatchObject({ x: 20, y: 20, w: 200, h: 40, style: { size: 32 } });
  });

  it("transform commit of strokes plus items is one undo step", () => {
    const d = NoteDoc.create();
    const [sid] = d.addStrokes(0, [buildStroke({ id: "x", brush: "", def: LEGACY.pen, color: "#000000", size: 2, pressure: DEFAULT_PRESSURE, points: [0, 0, 0.5, 0, 0, 0, 5, 5, 0.5, 0, 0, 4] })]);
    const id = d.addItem(0, { kind: "text", text: "hi", style, x: 10, y: 10, w: 100, h: 20, rot: 0, opacity: 1 });
    const items = d.items(0).toArray().map(readItem);
    d.group(() => {
      d.rewriteStrokes(0, [{ id: sid, points: [1, 1, 0.5, 0, 0, 0, 6, 6, 0.5, 0, 0, 4], size: 2 }]);
      d.updateItems(0, itemEdits(items, translate(5, 0)));
    });
    expect(readItem(d.items(0).get(0)).x).toBe(15);
    d.undo.undo();
    expect(readItem(d.items(0).get(0)).x).toBe(10);
    expect(d.items(0).length).toBe(1);
    expect(id).toBeTruthy();
  });

  it("an unknown-kind item moves but offers no Edit text", () => {
    const other = { id: "o", kind: "chart", x: 0, y: 0, w: 10, h: 10, rot: 0, opacity: 1 } as Item;
    expect(itemEdits([other], translate(3, 4))[0].patch).toMatchObject({ x: 3, y: 4 });
    expect(canEditText([], [other])).toBe(false);
    expect(canEditText([], [text()])).toBe(true);
    expect(canEditText(["s"], [text()])).toBe(false);
  });
});

describe("rehome", () => {
  it("moves selected objects to the other page with the strokes", () => {
    const d = NoteDoc.create();
    d.addPage(1);
    const id = d.addItem(0, { kind: "text", text: "hi", style, x: 10, y: 10, w: 100, h: 20, rot: 0, opacity: 1 });
    d.rehome(0, 1, [id], 0, -500);
    expect(d.items(0).length).toBe(0);
    expect(readItem(d.items(1).get(0))).toMatchObject({ id, y: -490 });
  });
});
