import { describe, expect, it } from "vitest";
import { cssFont, layoutText } from "./textlayout";
import type { TextStyle } from "../doc/items";

const style: TextStyle = { font: "sans", size: 10, color: "#000000", align: "left", bold: false, italic: false };
const measure = (s: string) => s.length * 10;

describe("layoutText", () => {
  it("wraps at width", () => {
    expect(layoutText("aaa bbb ccc", style, 50, measure).lines).toEqual(["aaa", "bbb", "ccc"]);
  });
  it("keeps words together while they fit", () => {
    expect(layoutText("aa bb cc", style, 50, measure).lines).toEqual(["aa bb", "cc"]);
  });
  it("breaks a word longer than the width", () => {
    expect(layoutText("abcdefgh", style, 30, measure).lines).toEqual(["abc", "def", "gh"]);
  });
  it("keeps blank lines", () => {
    expect(layoutText("a\n\nb", style, 50, measure).lines).toEqual(["a", "", "b"]);
  });
  it("height is lines × 1.3 × size", () => {
    expect(layoutText("a\nb", style, 50, measure).height).toBeCloseTo(26);
    expect(layoutText("", style, 50, measure).height).toBeCloseTo(13);
  });
});

describe("cssFont", () => {
  it("names the bundled family with weight, style and size", () => {
    expect(cssFont({ ...style, bold: true, italic: true, size: 18 })).toBe('italic 700 18px "Strata Sans", sans-serif');
    expect(cssFont({ ...style, font: "mono" })).toBe('normal 400 10px "Strata Mono", monospace');
  });
});
