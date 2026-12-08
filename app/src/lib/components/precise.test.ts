import { describe, expect, it } from "vitest";
import { scrub } from "./precise";

describe("scrub", () => {
  it("tracks the pointer 1:1 on the slider", () => {
    expect(scrub(0, 50, 0, 100, 0, 1)).toBeCloseTo(0.5);
  });
  it("moves slower the further the pointer is from the slider", () => {
    const near = scrub(0, 50, 0, 100, 0, 1);
    const off = scrub(0, 50, 60, 100, 0, 1);
    const far = scrub(0, 50, 240, 100, 0, 1);
    expect(off).toBeLessThan(near / 1.5);
    expect(far).toBeLessThan(off / 2);
    expect(far).toBeGreaterThan(0);
  });
  it("clamps to the range", () => {
    expect(scrub(0.9, 50, 0, 100, 0, 1)).toBe(1);
    expect(scrub(0.1, -50, 0, 100, 0, 1)).toBe(0);
  });
});
