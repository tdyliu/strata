import { describe, expect, it } from "vitest";
import { blendFor, flipInk, hsl, inkColor } from "./flip";

describe("flipInk", () => {
  it("swaps black and white", () => {
    expect(flipInk("#000000")).toBe("#ffffff");
    expect(flipInk("#ffffff")).toBe("#000000");
  });
  it("keeps a dark blue's hue and makes it light", () => {
    const [h0] = hsl("#1E3A8A");
    const [h1, , l1] = hsl(flipInk("#1E3A8A"));
    expect(Math.abs(h1 - h0)).toBeLessThan(2);
    expect(l1).toBeGreaterThanOrEqual(0.6);
  });
  it("leaves middle grey in the middle", () => {
    expect(Math.abs(hsl(flipInk("#808080"))[2] - 0.5)).toBeLessThan(0.02);
  });
});

describe("blendFor", () => {
  it("multiplies highlighters on light paper", () => {
    expect(blendFor("multiply", false, false)).toEqual(["DST_COLOR", "ONE_MINUS_SRC_ALPHA"]);
  });
  it("screens highlighters on flipped paper", () => {
    expect(blendFor("multiply", true, false)).toEqual(["ONE", "ONE_MINUS_SRC_COLOR"]);
  });
  it("draws normal ink normally", () => {
    expect(blendFor("normal", true, false)).toEqual(["ONE", "ONE_MINUS_SRC_ALPHA"]);
  });
  it("draws normally at a translucent layer's empty start", () => {
    expect(blendFor("multiply", true, true)).toEqual(["ONE", "ONE_MINUS_SRC_ALPHA"]);
    expect(blendFor("multiply", false, true)).toEqual(["ONE", "ONE_MINUS_SRC_ALPHA"]);
  });
});

describe("inkColor", () => {
  it("flips pen ink but keeps highlighter colour (screening handles dark paper)", () => {
    expect(inkColor("#000000", true, "normal")).not.toBe("#000000");
    expect(inkColor("#F2D43A", true, "multiply")).toBe("#F2D43A");
    expect(inkColor("#000000", false, "normal")).toBe("#000000");
  });
});
