import { describe, expect, it } from "vitest";
import { IDENTITY } from "./camera";
import { IDENT, applyPoints, applyToItem, lassoPickItems, compose, handleAt, lassoPick, pointInPolygon, rotateAbout, scaleAbout, selectionBox, translate, uniformScale } from "./select";

const sq = (ids: string, x: number, y: number, n = 6) => {
  const points: number[] = [];
  for (let i = 0; i < n; i++) points.push(x + i, y, 0.5, 0, 0, i * 4);
  return { id: ids, points, bbox: new Float32Array([x - 1, y - 1, x + n, y + 1]) };
};

describe("pointInPolygon", () => {
  // A "C" shape: concave on the right.
  const c = [0, 0, 100, 0, 100, 20, 20, 20, 20, 80, 100, 80, 100, 100, 0, 100];
  it("handles concave polygons", () => {
    expect(pointInPolygon(c, 10, 50)).toBe(true);
    expect(pointInPolygon(c, 60, 50)).toBe(false);
    expect(pointInPolygon(c, 60, 10)).toBe(true);
    expect(pointInPolygon(c, 150, 50)).toBe(false);
  });
});

describe("lassoPick", () => {
  const box = [0, 0, 50, 0, 50, 50, 0, 50];
  it("picks strokes with at least half their points inside", () => {
    const inside = sq("in", 10, 10);
    const half = sq("half", 47, 20); // 47..52: 47,48,49 inside → 3 of 6
    const out = sq("out", 60, 10);
    expect(lassoPick(box, [inside, half, out])).toEqual(["in", "half"]);
  });
  it("short strokes count with any point inside", () => {
    expect(lassoPick(box, [sq("dot", 49, 10, 2)])).toEqual(["dot"]);
  });
});

describe("affine", () => {
  it("rotating 90° about a point and back is the identity", () => {
    const m = compose(rotateAbout(10, 20, -Math.PI / 2), rotateAbout(10, 20, Math.PI / 2));
    for (let i = 0; i < 9; i++) expect(m[i]).toBeCloseTo(IDENT[i], 4);
  });
  it("applyPoints moves x, y and keeps the rest", () => {
    const out = applyPoints(translate(5, -2), [1, 1, 0.7, 10, -5, 40]);
    expect(out[0]).toBeCloseTo(6);
    expect(out[1]).toBeCloseTo(-1);
    expect(out.slice(2)).toEqual([0.7, 10, -5, 40]);
    const r = applyPoints(rotateAbout(0, 0, Math.PI / 2), [1, 0, 0.5, 0, 0, 0]);
    expect(r[0]).toBeCloseTo(0);
    expect(r[1]).toBeCloseTo(1);
  });
  it("uniformScale", () => {
    expect(uniformScale(scaleAbout(3, 4, 2, 2))).toBeCloseTo(2);
    expect(uniformScale(compose(rotateAbout(0, 0, 1), scaleAbout(0, 0, 3, 3)))).toBeCloseTo(3);
  });
});

describe("selection box and handles", () => {
  it("box from bboxes", () => {
    expect(selectionBox([sq("a", 0, 0), sq("b", 20, 30)])).toEqual({ x0: -1, y0: -1, x1: 26, y1: 31 });
  });
  it("finds handles on a rotated box", () => {
    const box = { x0: 0, y0: 0, x1: 100, y1: 50 };
    const m = rotateAbout(50, 25, Math.PI / 2);
    // (0,0) rotated 90° about (50,25) lands at (75,-25): the nw corner.
    expect(handleAt(box, m, IDENTITY, 75, -25)).toBe("nw");
    expect(handleAt(box, m, IDENTITY, 50, 25)).toBe("move");
    expect(handleAt(box, m, IDENTITY, 300, 300)).toBeNull();
    // rotate handle: 32 px above the top edge's middle (50,-32) → rotated to (107, 25)
    expect(handleAt(box, m, IDENTITY, 107, 25)).toBe("rotate");
  });
});

describe("lassoPickItems", () => {
  const sq = [0, 0, 100, 0, 100, 100, 0, 100];
  const it0 = (id: string, x: number, y: number, w = 20, h = 20) => ({ id, x, y, w, h, rot: 0 });
  it("lassoPickItems picks by centre or corner", () => {
    expect(lassoPickItems(sq, [it0("in", 50, 50), it0("corner", 105, 105), it0("out", 200, 200), it0("around", 50, 50, 400, 400)])).toEqual(["in", "corner", "around"]);
  });
});

describe("applyToItem", () => {
  const it0 = { x: 10, y: 0, w: 20, h: 10, rot: 0 };
  it("applyToItem: rotate 90 about origin moves (10,0) to (0,10) and adds 90 to rot", () => {
    const r = applyToItem(rotateAbout(0, 0, Math.PI / 2), it0);
    expect(r.x).toBeCloseTo(0);
    expect(r.y).toBeCloseTo(10);
    expect(r.rot).toBeCloseTo(90);
    expect([r.w, r.h]).toEqual([20, 10]);
  });
  it("scale 2 doubles w and h", () => {
    const r = applyToItem(scaleAbout(0, 0, 2, 2), it0);
    expect(r).toMatchObject({ x: 20, y: 0, w: 40, h: 20 });
  });
});
