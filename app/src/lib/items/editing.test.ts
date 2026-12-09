import { describe, expect, it } from "vitest";
import { NoteDoc } from "../doc/note";
import { readItem, type TextStyle } from "../doc/items";
import { commitEdit, defaultTextStyle, editorTransform, measureText } from "./editing";

const style: TextStyle = { font: "sans", size: 10, color: "#000000", align: "left", bold: false, italic: false };
const view = (scale: number, angle = 0) => ({ x: 5, y: 7, scale, angle });
const nums = (m: string) => m.slice(7, -1).split(",").map(Number);
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 6));

describe("editorTransform", () => {
  it("at zoom 2 rotation 0 scales by 2 and translates to the box", () => {
    // Box 40×20 centred at (100, 50) on a page whose origin is (10, 0): top-left at world (90, 40).
    close(nums(editorTransform({ x: 100, y: 50, w: 40, h: 20, rot: 0 }, [10, 0], view(2))), [2, 0, 0, 2, 5 + 2 * 90, 7 + 2 * 40]);
  });
  it("with rot 90 includes the quarter turn about the centre", () => {
    // Local (0, 0) is the box's top-left; turned 90° clockwise about (0, 0) it lands at (h/2, -w/2) from the centre.
    close(nums(editorTransform({ x: 0, y: 0, w: 40, h: 20, rot: 90 }, [0, 0], view(1))), [0, 1, -1, 0, 5 + 10, 7 - 20]);
  });
});

describe("commitEdit", () => {
  it("a new box with text is added in one undo step", () => {
    const d = NoteDoc.create();
    commitEdit(d, 0, { kind: "text", x: 10, y: 20, w: 100, style, layer: "base" }, "Hello", style, () => 13);
    const it = readItem(d.items(0).get(0));
    expect(it).toMatchObject({ kind: "text", text: "Hello", x: 10, w: 100, h: 13, layer: "base" });
    d.undo.undo();
    expect(d.items(0).length).toBe(0);
  });

  it("an edit session on an existing box is one undo step", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, { kind: "text", text: "a", style, x: 0, y: 0, w: 50, h: 13, rot: 0, opacity: 1 });
    commitEdit(d, 0, { id }, "a\nb", { ...style, bold: true }, () => 26);
    expect(readItem(d.items(0).get(0))).toMatchObject({ text: "a\nb", h: 26, style: { bold: true } });
    d.undo.undo();
    expect(readItem(d.items(0).get(0))).toMatchObject({ text: "a", h: 13, style: { bold: false } });
  });

  it("ending an edit with empty text removes the box", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, { kind: "text", text: "a", style, x: 0, y: 0, w: 50, h: 13, rot: 0, opacity: 1 });
    commitEdit(d, 0, { id }, "  ", style, () => 13);
    expect(d.items(0).length).toBe(0);
  });

  it("an empty new box adds nothing", () => {
    const d = NoteDoc.create();
    commitEdit(d, 0, { kind: "text", x: 0, y: 0, w: 50, style }, "", style, () => 13);
    expect(d.items(0).length).toBe(0);
    expect(d.undo.canUndo()).toBe(false);
  });

  it("a box whose height grows keeps its top edge", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, { kind: "text", text: "a", style, x: 0, y: 100, w: 50, h: 20, rot: 0, opacity: 1 });
    commitEdit(d, 0, { id }, "a\nb", style, () => 40);
    expect(readItem(d.items(0).get(0))).toMatchObject({ y: 110, h: 40 });
  });
});

describe("commitEdit on stickies", () => {
  it("keeps the sticky's size and place", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, { kind: "sticky", text: "", color: "#FFE58A", open: true, style, x: 50, y: 60, w: 200, h: 200, rot: 0, opacity: 1 });
    commitEdit(d, 0, { id }, "note", style, () => 13);
    expect(readItem(d.items(0).get(0))).toMatchObject({ text: "note", x: 50, y: 60, w: 200, h: 200 });
  });
});

describe("measureText", () => {
  it("sets h from layoutText", () => {
    expect(measureText("a\nb\nc", style, 100, (s) => s.length)).toBeCloseTo(39);
  });
});

describe("defaultTextStyle", () => {
  it("is the sans at 16 in the given colour", () => {
    expect(defaultTextStyle("#AA0000")).toEqual({ ...style, size: 16, color: "#AA0000" });
  });
});
