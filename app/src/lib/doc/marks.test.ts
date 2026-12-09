import { describe, expect, it } from "vitest";
import { NoteDoc } from "./note";
import { addMark, deleteMark, marks } from "./marks";
import { selectionQuads } from "../pdf/text";

const quad = [10, 20, 110, 20, 10, 40, 110, 40];

describe("marks", () => {
  it("addMark and deleteMark are single undoable steps", () => {
    const d = NoteDoc.create();
    const id = addMark(d, 0, { quads: quad, color: "#F2D43A", text: "hello" });
    expect(marks(d, 0)).toEqual([{ id, quads: quad, color: "#F2D43A", text: "hello" }]);
    d.undo.undo();
    expect(marks(d, 0)).toEqual([]);
    d.undo.redo();
    deleteMark(d, 0, id);
    expect(marks(d, 0)).toEqual([]);
    d.undo.undo();
    expect(marks(d, 0)).toHaveLength(1);
  });

  it("rotate with their page", () => {
    const d = NoteDoc.create();
    d.setPageBg([0], { kind: "image", asset: "e".repeat(64) }, [100, 200]);
    addMark(d, 0, { quads: quad, color: "#F2D43A", text: "x" });
    d.rotatePages([0], 1);
    // Clockwise on 100x200: (x, y) -> (200 - y, x).
    expect(marks(d, 0)[0].quads).toEqual([180, 10, 180, 110, 160, 10, 160, 110]);
  });
});

describe("selectionQuads", () => {
  const id = (x: number, y: number): [number, number] => [x, y];

  it("merges rects on one line into one quad", () => {
    const rects = [
      { left: 10, top: 20, right: 50, bottom: 40 },
      { left: 52, top: 21, right: 110, bottom: 39 },
      { left: 10, top: 50, right: 80, bottom: 70 },
    ];
    expect(selectionQuads(rects, id)).toEqual([
      [10, 20, 110, 20, 10, 40, 110, 40],
      [10, 50, 80, 50, 10, 70, 80, 70],
    ].flat());
  });

  it("drops empty rects", () => {
    expect(selectionQuads([{ left: 5, top: 5, right: 5, bottom: 20 }], id)).toEqual([]);
  });
});
