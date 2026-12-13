import { describe, expect, it } from "vitest";
import { MM_PER_PX, sizeLabel, snapSize } from "./units";

describe("brush sizes in mm", () => {
  it("labels by size", () => {
    expect(sizeLabel(1.5)).toBe("0.40 mm");
    expect(sizeLabel(8)).toBe("2.1 mm");
    expect(sizeLabel(60, false)).toBe("16");
  });
  it("snaps to 0.05 mm on fine pens and stays in range", () => {
    expect(snapSize(1.5, 0.3, 6) * MM_PER_PX).toBeCloseTo(0.4, 6);
    expect(snapSize(0.1, 0.3, 6)).toBe(0.3);
    expect(snapSize(100, 0.3, 6)).toBe(6);
    expect(snapSize(30, 4, 200) * MM_PER_PX).toBeCloseTo(8, 6);
  });
});
