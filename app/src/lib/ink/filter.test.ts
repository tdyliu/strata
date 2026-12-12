import { describe, expect, it } from "vitest";
import { OneEuro } from "./filter";

describe("OneEuro", () => {
  it("passes the first sample through", () => {
    expect(new OneEuro().filter(42, 7, 0)).toEqual([42, 7]);
  });

  it("holds a constant signal exactly", () => {
    const f = new OneEuro();
    for (let t = 0; t < 200; t += 4) {
      const [x, y] = f.filter(10, 20, t);
      expect(x).toBeCloseTo(10, 9);
      expect(y).toBeCloseTo(20, 9);
    }
  });

  it("reduces jitter around a still point", () => {
    const f = new OneEuro();
    let raw = 0;
    let out = 0;
    for (let i = 0; i < 400; i++) {
      const x = 100 + (i % 2 ? 0.5 : -0.5);
      const [y] = f.filter(x, 0, i * 8);
      if (i > 50) {
        raw += (x - 100) ** 2;
        out += (y - 100) ** 2;
      }
    }
    expect(out).toBeLessThan(raw * 0.6);
  });

  it("keeps the humps of a small, fast 'm' (the vertical axis rides the overall speed)", () => {
    const f = new OneEuro();
    const H = 5;
    const P = 50; // ms per hump: quick handwriting
    let lo = 0;
    let hi = -Infinity;
    for (let t = 0; t <= P * 4; t += 8.3) {
      const [, y] = f.filter(0.25 * t, -H * Math.abs(Math.sin((Math.PI * t) / P)), t);
      if (t > P * 1.5 && t < P * 3.5) {
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      }
    }
    expect((hi - lo) / H).toBeGreaterThan(0.75);
  });

  it("tolerates duplicate timestamps", () => {
    const f = new OneEuro();
    f.filter(0, 0, 10);
    expect(f.filter(5, 5, 10).every(Number.isFinite)).toBe(true);
  });

  it("clone continues independently", () => {
    const f = new OneEuro();
    f.filter(0, 0, 0);
    f.filter(10, 3, 4);
    const g = f.clone();
    expect(g.filter(20, 6, 8)).toEqual(f.filter(20, 6, 8));
  });
});
