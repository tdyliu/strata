import { describe, expect, it } from "vitest";
import { scrub, snapValue } from "./precise";

describe("snapValue", () => {
  it("snaps to the step and writes it the way the browser does", () => {
    expect(snapValue(0.1 + 0.2, 0, 0.1)).toBe("0.3");
    expect(snapValue(1.52, 0.1, 0.1)).toBe("1.5");
    expect(snapValue(7, 0, 1)).toBe("7");
    expect(snapValue(0.123, 0, 0.01)).toBe("0.12");
  });
});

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
