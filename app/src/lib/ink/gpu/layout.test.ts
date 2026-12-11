import { describe, expect, it } from "vitest";
import { LAYOUTS, Layout } from "./layout";

describe("uniform layout", () => {
  it("places fields by std140 / WGSL rules", () => {
    const l = new Layout([["a", "f"], ["b", "v3"], ["c", "f"], ["d", "v2"], ["e", "m3"], ["f", "v2"]]);
    expect(l.at).toEqual({ a: 0, b: 4, c: 7, d: 8, e: 12, f: 24 });
    expect(l.size).toBe(28);
  });

  it("writes a mat3 as three padded columns", () => {
    const l = new Layout([["m", "m3"]]);
    const buf = new Float32Array(l.size);
    l.set(buf, "m", [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect([...buf]).toEqual([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0]);
  });

  it("keeps every pipeline's block small and aligned", () => {
    for (const l of Object.values(LAYOUTS)) {
      expect(l.size % 4).toBe(0);
      expect(l.size * 4).toBeLessThanOrEqual(256); // one ring slot in the WebGPU backend
    }
  });

  it("refuses an unknown field", () => {
    expect(() => LAYOUTS.composite.set(new Float32Array(4), "nope", 1)).toThrow();
  });
});
