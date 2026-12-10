import { describe, expect, it } from "vitest";
import { overviewBounds, overviewSize } from "./overview";

describe("overviewBounds", () => {
  const view = { x: 1000, y: 1000, w: 100, h: 50 };
  it("clips a huge canvas to 5 x 5 view sizes centred on the view", () => {
    expect(overviewBounds({ x: -1e6, y: -1e6, w: 2e6, h: 2e6 }, view)).toEqual({ x: 800, y: 900, w: 500, h: 250 });
  });
  it("keeps content smaller than that whole", () => {
    const page = { x: 1000, y: 1000, w: 120, h: 60 };
    expect(overviewBounds(page, view)).toEqual(page);
  });
  it("is null with no content", () => expect(overviewBounds(null, view)).toBeNull());
  it("is null when content lies outside the window", () => expect(overviewBounds({ x: 0, y: 0, w: 10, h: 10 }, view)).toBeNull());
});

describe("overviewSize", () => {
  it("fits an A4 page into 1024 px tall", () => expect(overviewSize({ x: 0, y: 0, w: 794, h: 1123 })).toEqual([724, 1024]));
  it("fits a 10:1 strip", () => expect(overviewSize({ x: 0, y: 0, w: 1000, h: 100 })).toEqual([1024, 102]));
  it("never makes a side zero", () => expect(overviewSize({ x: 0, y: 0, w: 1e6, h: 1 })).toEqual([1024, 1]));
});
