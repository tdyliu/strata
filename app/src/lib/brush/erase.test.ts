import { describe, expect, it } from "vitest";
import { arcTo, cutStroke } from "./erase";

/** Straight line 0..100 along y=0, one point per 10 units: x, y, p, tiltX, tiltY, t. */
const line = Array.from({ length: 11 }, (_, i) => [i * 10, 0, 0.5, 0, 0, i * 10]).flat();

describe("cutStroke", () => {
  it("cuts a hole in the middle, ends interpolated at the disc edge", () => {
    const runs = cutStroke(line, 50, 0, 50, 0, 5)!;
    expect(runs).toHaveLength(2);
    const [a, b] = runs;
    expect(a[0]).toBe(0);
    expect(a[a.length - 6]).toBeCloseTo(45, 0);
    expect(Math.abs(a[a.length - 6] - 45)).toBeLessThan(0.5);
    expect(Math.abs(b[0] - 55)).toBeLessThan(0.5);
    expect(b[b.length - 6]).toBe(100);
    expect(b[5]).toBeCloseTo(55, 1); // t lerped with x
  });

  it("returns null when the disc misses", () => {
    expect(cutStroke(line, 50, 40, 60, 40, 5)).toBeNull();
  });

  it("returns [] when the disc covers the stroke", () => {
    expect(cutStroke(line, 0, 0, 100, 0, 5)).toEqual([]);
  });

  it("returns [] for a dot inside the disc", () => {
    expect(cutStroke([3, 4, 1, 0, 0, 0], 0, 0, 0, 0, 6)).toEqual([]);
  });

  it("swept segment cuts where a single disc would not", () => {
    const runs = cutStroke(line, 20, -20, 20, 20, 2)!;
    expect(runs).toHaveLength(2);
    expect(Math.abs(runs[0][runs[0].length - 6] - 18)).toBeLessThan(0.5);
    expect(Math.abs(runs[1][0] - 22)).toBeLessThan(0.5);
  });
});

describe("arcTo", () => {
  it("measures along the stroke to a point on it", () => {
    const pts = [0, 0, 0.5, 0, 0, 0, 10, 0, 0.5, 0, 0, 1, 10, 10, 0.5, 0, 0, 2];
    expect(arcTo(pts, 0, 0)).toBe(0);
    expect(arcTo(pts, 4, 0)).toBeCloseTo(4);
    expect(arcTo(pts, 10, 6)).toBeCloseTo(16);
  });
});
