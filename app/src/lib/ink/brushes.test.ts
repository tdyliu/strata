import { describe, expect, it } from "vitest";
import { BRUSHES, DEFAULT_PRESSURE_K, PRESSURE_K_RANGE, StampEmitter, pressureCurve, stampParams } from "./brushes";

describe("pressureCurve", () => {
  const ks = [PRESSURE_K_RANGE[0], -1.5, -1e-4, 0, 1e-4, DEFAULT_PRESSURE_K, PRESSURE_K_RANGE[1]];

  it("fixes the endpoints for every response", () => {
    for (const k of ks) {
      expect(pressureCurve(0, k)).toBeCloseTo(0, 9);
      expect(pressureCurve(1, k)).toBeCloseTo(1, 9);
    }
  });
  it("clamps out-of-range and missing input", () => {
    for (const k of ks) {
      expect(pressureCurve(-1, k)).toBe(0);
      expect(pressureCurve(2, k)).toBeCloseTo(1, 9);
      expect(pressureCurve(Number.NaN, k)).toBe(0);
    }
  });
  it("is monotonic for every response", () => {
    for (const k of ks) {
      let prev = -1;
      for (let p = 0; p <= 1.0001; p += 0.01) {
        const v = pressureCurve(p, k);
        expect(v).toBeGreaterThanOrEqual(prev);
        prev = v;
      }
    }
  });
  it("k = 0 is linear and is continuous around it", () => {
    expect(pressureCurve(0.3, 0)).toBeCloseTo(0.3, 9);
    expect(pressureCurve(0.3, 1e-4)).toBeCloseTo(0.3, 4);
    expect(pressureCurve(0.3, -1e-4)).toBeCloseTo(0.3, 4);
  });
  it("positive k is softer (reaches the top sooner), negative is firmer", () => {
    expect(pressureCurve(0.5, 2)).toBeGreaterThan(0.5);
    expect(pressureCurve(0.5, -2)).toBeLessThan(0.5);
    expect(pressureCurve(0.5, 3)).toBeGreaterThan(pressureCurve(0.5, 2));
  });
  it("the default is a gentle soft curve", () => {
    const mid = pressureCurve(0.5);
    expect(mid).toBeGreaterThan(0.6);
    expect(mid).toBeLessThan(0.8);
    expect(pressureCurve(0.8)).toBeGreaterThan(0.9);
  });
});

describe("stampParams", () => {
  it("pen radius grows with pressure and never exceeds half the size", () => {
    const lo = stampParams(BRUSHES.pen, 10, 0.1, 0, 0);
    const hi = stampParams(BRUSHES.pen, 10, 1, 0, 0);
    expect(hi.r).toBeGreaterThan(lo.r);
    expect(hi.r).toBeCloseTo(5);
    expect(lo.r).toBeGreaterThan(0);
  });
  it("marker ignores pressure", () => {
    expect(stampParams(BRUSHES.marker, 20, 0.1, 0, 0)).toEqual(stampParams(BRUSHES.marker, 20, 1, 0, 0));
  });
  it("pencil gets darker with pressure and wider with tilt", () => {
    const light = stampParams(BRUSHES.pencil, 8, 0.2, 0, 0);
    const dark = stampParams(BRUSHES.pencil, 8, 0.9, 0, 0);
    const tilted = stampParams(BRUSHES.pencil, 8, 0.9, 60, 0);
    expect(dark.a).toBeGreaterThan(light.a);
    expect(tilted.r).toBeGreaterThan(dark.r);
  });
});

describe("StampEmitter", () => {
  const stampsOf = (e: StampEmitter) => {
    const out: number[][] = [];
    const s = e.stamps;
    for (let i = 0; i < e.count; i++) out.push(Array.from(s.subarray(i * 4, i * 4 + 4)));
    return out;
  };

  it("stamps the first point", () => {
    const e = new StampEmitter(BRUSHES.marker, 10);
    e.add(5, 5, 1, 0, 0);
    expect(e.count).toBe(1);
    expect(stampsOf(e)[0].slice(0, 2)).toEqual([5, 5]);
  });

  it("spaces stamps evenly across many small segments", () => {
    const e = new StampEmitter(BRUSHES.marker, 10);
    for (let x = 0; x <= 100; x += 0.37) e.add(x, 0, 1, 0, 0);
    const xs = stampsOf(e).map((s) => s[0]);
    const gaps = xs.slice(1).map((x, i) => x - xs[i]);
    const spacing = BRUSHES.marker.spacing * 10; // diameter * spacing
    for (const g of gaps) expect(g).toBeCloseTo(spacing, 3);
    expect(xs.length).toBe(Math.round(xs[xs.length - 1] / spacing) + 1);
  });

  it("does not stamp repeated identical points", () => {
    const e = new StampEmitter(BRUSHES.pen, 4);
    e.add(1, 1, 0.5, 0, 0);
    e.add(1, 1, 0.5, 0, 0);
    e.add(1, 1, 0.5, 0, 0);
    expect(e.count).toBe(1);
  });

  it("clone is independent (used for predicted points)", () => {
    const e = new StampEmitter(BRUSHES.pen, 4);
    e.add(0, 0, 1, 0, 0);
    e.add(10, 0, 1, 0, 0);
    const n = e.count;
    const c = e.clone();
    c.add(40, 0, 1, 0, 0);
    expect(c.count).toBeGreaterThan(n);
    expect(e.count).toBe(n);
    e.add(40, 0, 1, 0, 0);
    expect(stampsOf(e)).toEqual(stampsOf(c));
  });

  it("is deterministic", () => {
    const run = () => {
      const e = new StampEmitter(BRUSHES.pencil, 6);
      for (let i = 0; i < 50; i++) e.add(i * 1.3, Math.sin(i) * 9, (i % 10) / 10, i, -i);
      return Array.from(e.stamps.subarray(0, e.count * 4));
    };
    expect(run()).toEqual(run());
  });

  it("computes a bounding box that contains every stamp disc", () => {
    const e = new StampEmitter(BRUSHES.pen, 8);
    e.add(-3, 4, 1, 0, 0);
    e.add(20, -9, 1, 0, 0);
    const [x0, y0, x1, y1] = e.bbox;
    for (const [x, y, r] of stampsOf(e)) {
      expect(x - r).toBeGreaterThanOrEqual(x0);
      expect(y - r).toBeGreaterThanOrEqual(y0);
      expect(x + r).toBeLessThanOrEqual(x1);
      expect(y + r).toBeLessThanOrEqual(y1);
    }
  });
});
