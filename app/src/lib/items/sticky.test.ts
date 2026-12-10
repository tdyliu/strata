import { describe, expect, it } from "vitest";
import { NoteDoc } from "../doc/note";
import { readItem, type StickyItem } from "../doc/items";
import { STICKY_ICON, isStickyTap, newSticky, stickyHit, toggleSticky } from "./sticky";

const style = { font: "sans", size: 16, color: "#1A1A1A", align: "left", bold: false, italic: false } as const;
const sticky = (open: boolean): StickyItem => ({ id: "s", kind: "sticky", x: 100, y: 100, w: 200, h: 200, rot: 0, opacity: 1, text: "", color: "#FFE58A", open, style });

describe("sticky notes", () => {
  it("folded sticky hit area is the 28-unit icon", () => {
    expect(STICKY_ICON).toBe(28);
    expect(stickyHit(sticky(false), 113, 113)).toBe(true);
    expect(stickyHit(sticky(false), 120, 100)).toBe(false);
  });

  it("open sticky hit area is w×h", () => {
    expect(stickyHit(sticky(true), 190, 190)).toBe(true);
    expect(stickyHit(sticky(true), 201, 100)).toBe(false);
  });

  it("toggling open is one undo step", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, newSticky(50, 60, "#A8D8FF", style));
    toggleSticky(d, 0, id);
    expect((readItem(d.items(0).get(0)) as StickyItem).open).toBe(false);
    d.undo.undo();
    expect((readItem(d.items(0).get(0)) as StickyItem).open).toBe(true);
  });

  it("a new sticky is open, 200×200, at the point, with no layer", () => {
    expect(newSticky(50, 60, "#A8D8FF", style)).toMatchObject({ kind: "sticky", x: 50, y: 60, w: 200, h: 200, open: true, color: "#A8D8FF", text: "" });
    expect("layer" in newSticky(0, 0, "#A8D8FF", style)).toBe(false);
  });

  it("a tap is under 6 px of movement and 300 ms", () => {
    expect(isStickyTap({ x: 0, y: 0, t: 0 }, { x: 3, y: 4, t: 250 })).toBe(true);
    expect(isStickyTap({ x: 0, y: 0, t: 0 }, { x: 6, y: 0, t: 100 })).toBe(false);
    expect(isStickyTap({ x: 0, y: 0, t: 0 }, { x: 0, y: 0, t: 301 })).toBe(false);
  });

  it("stickies ignore itemsToLayer", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, newSticky(0, 0, "#FFE58A", style));
    d.itemsToLayer(0, [id], "x");
    expect(readItem(d.items(0).get(0)).layer).toBeUndefined();
  });
});
