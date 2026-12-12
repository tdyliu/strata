import { describe, expect, it } from "vitest";
import { DEFAULT_SETUP, GAP, PAPER_COLORS, layoutPages, pageSizeOf, readSetup, spreadOf } from "./paper";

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

describe("paper colours and textures in setup", () => {
  const m = (o: Record<string, unknown>) => ({ get: (k: string) => o[k] });
  it("reads a texture id", () => {
    expect(readSetup(m({ ...DEFAULT_SETUP, texture: "crumpled" })).texture).toBe("crumpled");
  });
  it("ignores a bad or empty texture", () => {
    expect(readSetup(m({ ...DEFAULT_SETUP, texture: 5 })).texture).toBeUndefined();
    expect(readSetup(m({ ...DEFAULT_SETUP, texture: "" })).texture).toBeUndefined();
  });
  it("starts the colours with None", () => {
    expect(PAPER_COLORS[0]).toEqual(["#FFFFFF", "None"]);
    expect(PAPER_COLORS.map(([, n]) => n)).toEqual(["None", "Off-white", "Drafting film", "Cream", "Legal yellow", "Pale blue", "Pale green", "Pink", "Grey", "Kraft brown", "Dark"]);
  });
});

describe("page arrangements", () => {
  const s = { ...DEFAULT_SETUP, paper: "a4" as const };
  const sizes: [number, number][] = [[100, 200], [100, 200], [100, 200]];
  it("stacks single pages down the screen by default", () => {
    expect(layoutPages(s, sizes).map((r) => [r.x, r.y])).toEqual([[0, 0], [0, 232], [0, 464]]);
  });
  it("runs pages across", () => {
    expect(layoutPages(s, sizes, 0, { flow: "horizontal", spread: "single" }).map((r) => [r.x, r.y])).toEqual([[0, 0], [132, 0], [264, 0]]);
  });
  it("pairs pages with a gap, or touching like a book; an odd last page sits alone, centred", () => {
    expect(layoutPages(s, sizes, 0, { flow: "vertical", spread: "double" }).map((r) => [r.x, r.y])).toEqual([[0, 0], [132, 0], [66, 264]]);
    expect(layoutPages(s, sizes, 0, { flow: "vertical", spread: "book" }).map((r) => [r.x, r.y])).toEqual([[0, 0], [100, 0], [50, 264]]);
    expect(layoutPages(s, sizes, 0, { flow: "horizontal", spread: "book" }).map((r) => [r.x, r.y])).toEqual([[0, 0], [100, 0], [264, 0]]);
  });
  it("knows which pages show together", () => {
    expect(spreadOf(2, { flow: "vertical", spread: "single" }, 3)).toEqual([2]);
    expect(spreadOf(1, { flow: "vertical", spread: "book" }, 3)).toEqual([0, 1]);
    expect(spreadOf(2, { flow: "vertical", spread: "double" }, 3)).toEqual([2]);
  });
});
