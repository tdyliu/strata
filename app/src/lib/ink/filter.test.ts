import { describe, expect, it } from "vitest";
import { OneEuro } from "./filter";

describe("OneEuro", () => {
  it("passes the first sample through", () => {
    expect(new OneEuro().filter(42, 0)).toBe(42);
  });

  it("holds a constant signal exactly", () => {
    const f = new OneEuro();
    for (let t = 0; t < 200; t += 4) expect(f.filter(10, t)).toBeCloseTo(10, 9);
  });

  it("reduces jitter around a still point", () => {
    const f = new OneEuro(2, 0.03);
    let raw = 0;
    let out = 0;
    for (let i = 0; i < 400; i++) {
      const x = 100 + (i % 2 ? 1 : -1);
      const y = f.filter(x, i * 4);
      if (i > 50) {
        raw += (x - 100) ** 2;
        out += (y - 100) ** 2;
      }
    }
    expect(out).toBeLessThan(raw * 0.25);
  });

  it("lags less on fast motion than a fixed low-pass (beta adapts)", () => {
    const adaptive = new OneEuro(2, 0.05);
    const fixed = new OneEuro(2, 0);
    let a = 0;
    let b = 0;
    for (let i = 0; i <= 50; i++) {
      const x = i * 20; // 20 px every 4 ms: a fast stroke
      a = adaptive.filter(x, i * 4);
      b = fixed.filter(x, i * 4);
    }
    expect(1000 - a).toBeLessThan(1000 - b);
  });

  it("tolerates duplicate timestamps", () => {
    const f = new OneEuro();
    f.filter(0, 10);
    expect(Number.isFinite(f.filter(5, 10))).toBe(true);
  });

  it("clone continues independently", () => {
    const f = new OneEuro();
    f.filter(0, 0);
    f.filter(10, 4);
    const g = f.clone();
    expect(g.filter(20, 8)).toBe(f.filter(20, 8));
  });
});
