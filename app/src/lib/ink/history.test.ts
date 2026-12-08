import { describe, expect, it } from "vitest";
import { History, apply, type Op } from "./history";

const ids = (a: { id: string }[]) => a.map((s) => s.id).join("");
const s = (id: string) => ({ id });

describe("ops", () => {
  it("remove then inverse restores z-order", () => {
    const page = { strokes: [s("a"), s("b"), s("c"), s("d")] };
    // erase c then a (indices as they were at the moment of each removal)
    const op: Op<{ id: string }> = {
      kind: "remove",
      items: [
        { stroke: page.strokes[2], index: 2 },
        { stroke: page.strokes[0], index: 0 },
      ],
    };
    apply(page, op);
    expect(ids(page.strokes)).toBe("bd");
    const h = new History<{ id: string }>();
    h.record(op);
    h.undo(page);
    expect(ids(page.strokes)).toBe("abcd");
    h.redo(page);
    expect(ids(page.strokes)).toBe("bd");
  });
});

describe("History", () => {
  it("undo/redo an add", () => {
    const page = { strokes: [s("a")] };
    const h = new History<{ id: string }>();
    const op: Op<{ id: string }> = { kind: "add", items: [{ stroke: s("b"), index: 1 }] };
    apply(page, op);
    h.record(op);
    expect(h.canUndo).toBe(true);
    h.undo(page);
    expect(ids(page.strokes)).toBe("a");
    expect(h.canRedo).toBe(true);
    h.redo(page);
    expect(ids(page.strokes)).toBe("ab");
  });

  it("recording clears redo", () => {
    const page = { strokes: [] as { id: string }[] };
    const h = new History<{ id: string }>();
    const add = (id: string): Op<{ id: string }> => ({
      kind: "add",
      items: [{ stroke: s(id), index: page.strokes.length }],
    });
    for (const id of "ab") {
      const op = add(id);
      apply(page, op);
      h.record(op);
    }
    h.undo(page);
    const op = add("c");
    apply(page, op);
    h.record(op);
    expect(h.canRedo).toBe(false);
    expect(ids(page.strokes)).toBe("ac");
  });

  it("drops the oldest entries past the limit", () => {
    const page = { strokes: [] as { id: string }[] };
    const h = new History<{ id: string }>(3);
    for (let i = 0; i < 5; i++) {
      const op: Op<{ id: string }> = { kind: "add", items: [{ stroke: s(String(i)), index: i }] };
      apply(page, op);
      h.record(op);
    }
    let n = 0;
    while (h.undo(page)) n++;
    expect(n).toBe(3);
    expect(ids(page.strokes)).toBe("01");
  });

  it("undo on empty history returns false", () => {
    expect(new History().undo({ strokes: [] })).toBe(false);
  });
});
