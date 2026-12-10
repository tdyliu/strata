import { describe, expect, it } from "vitest";
import { lodStep } from "./lod";

describe("lodStep", () => {
  it("draws strokes 4 px or wider in full", () => expect(lodStep(6, 500, false)).toBe(1));
  it("halves stamps for 2 to 4 px", () => expect(lodStep(3, 500, false)).toBe(2));
  it("quarters stamps under 2 px", () => expect(lodStep(1.5, 500, false)).toBe(4));
  it("leaves strokes with too few stamps alone", () => expect(lodStep(1, 3, false)).toBe(1));
  it("never thins buildup brushes, whose dabs layer", () => expect(lodStep(1, 500, true)).toBe(1));
  it("draws unknown widths in full", () => expect(lodStep(Infinity, 500, false)).toBe(1));
});
