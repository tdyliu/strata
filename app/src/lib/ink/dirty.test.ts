import { describe, expect, it } from "vitest";
import type { Stroke } from "./stroke";
import { intersects, strokeDiff, unionRect } from "./dirty";

const s = (x0: number, y0: number, x1: number, y1: number) => ({ bbox: new Float32Array([x0, y0, x1, y1]) }) as Stroke;
const off = [100, 1000] as const;

describe("strokeDiff", () => {
  const a = s(0, 0, 10, 10);
  const b = s(20, 20, 30, 40);

  it("erased stroke dirties its bounds", () => {
    expect(strokeDiff([a, b], [a], off)).toEqual({ x: 120, y: 1020, w: 10, h: 20 });
  });

  it("moved stroke dirties both places", () => {
    const b2 = s(50, 20, 60, 40);
    expect(strokeDiff([a, b], [a, b2], off)).toEqual({ x: 120, y: 1020, w: 40, h: 20 });
  });

  it("unchanged list is clean", () => {
    expect(strokeDiff([a, b], [a, b], off)).toBeNull();
  });

  it("restyled stroke counts", () => {
    expect(strokeDiff([a, b], [a, s(20, 20, 30, 40)], off)).toEqual({ x: 120, y: 1020, w: 10, h: 20 });
  });
});

describe("unionRect", () => {
  const r = { x: 1, y: 2, w: 3, h: 4 };
  it("passes one side through when the other is null", () => {
    expect(unionRect(null, r)).toEqual(r);
    expect(unionRect(r, null)).toEqual(r);
  });
  it("covers both", () => expect(unionRect(r, { x: 10, y: 0, w: 1, h: 1 })).toEqual({ x: 1, y: 0, w: 10, h: 6 }));
});

describe("intersects", () => {
  const view = { x: 0, y: 0, w: 100, h: 100 };
  it("is true for a bbox overlapping the rect", () => expect(intersects(view, [90, 90, 120, 120], [0, 0])).toBe(true));
  it("is false for a bbox just outside", () => expect(intersects(view, [101, 0, 110, 10], [0, 0])).toBe(false));
  it("applies the page offset", () => expect(intersects(view, [0, 0, 10, 10], [200, 0])).toBe(false));
});
