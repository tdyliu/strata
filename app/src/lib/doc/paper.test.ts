import { describe, expect, it } from "vitest";
import { DEFAULT_SETUP, GAP, layoutPages, pageSizeOf } from "./paper";

const page = (o: Record<string, unknown>) => ({ get: (k: string) => o[k] });

describe("layoutPages", () => {
  it("stacks mixed sizes centred", () => {
    const r = layoutPages(DEFAULT_SETUP, [
      [612, 792],
      [842, 595],
    ]);
    expect(r[0]).toEqual({ x: (842 - 612) / 2, y: 0, w: 612, h: 792 });
    expect(r[1]).toEqual({ x: 0, y: 792 + GAP, w: 842, h: 595 });
  });
});

describe("pageSizeOf", () => {
  it("uses the page's own size", () => {
    expect(pageSizeOf(DEFAULT_SETUP, page({ w: 612, h: 792 }))).toEqual([612, 792]);
  });

  it("swaps for rotate 90", () => {
    expect(pageSizeOf(DEFAULT_SETUP, page({ w: 612, h: 792, rotate: 90 }))).toEqual([792, 612]);
  });

  it("falls back to the setup size", () => {
    expect(pageSizeOf(DEFAULT_SETUP, page({}))).toEqual([794, 1123]);
  });
});
