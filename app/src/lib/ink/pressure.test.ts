import { describe, expect, it } from "vitest";
import {
  DEFAULT_PRESSURE,
  MAX_POINTS,
  calibrate,
  compile,
  isPressureSpec,
  movePoint,
  addPoint,
  removePoint,
  sampleExp,
  type Pt,
} from "./pressure";

const monotone = (f: (p: number) => number) => {
  let prev = -1;
  for (let p = 0; p <= 1.00001; p += 0.005) {
    const v = f(p);
    if (v < prev - 1e-12) return false;
    prev = v;
  }
  return true;
};

describe("compile", () => {
  it("exp spec matches the closed form", () => {
    const f = compile({ kind: "exp", k: 2 });
    expect(f(0.5)).toBeCloseTo(1 / (1 + Math.exp(-1)), 9);
  });

  it("points spec passes through every point and the fixed ends", () => {
    const pts: Pt[] = [
      [0.2, 0.5],
      [0.6, 0.7],
    ];
    const f = compile({ kind: "points", points: pts });
    expect(f(0)).toBe(0);
    expect(f(1)).toBeCloseTo(1, 9);
    for (const [x, y] of pts) expect(f(x)).toBeCloseTo(y, 9);
  });

  it("stays monotonic even with a steep step (no spline overshoot)", () => {
    const f = compile({
      kind: "points",
      points: [
        [0.3, 0.05],
        [0.35, 0.9],
        [0.4, 0.92],
      ],
    });
    expect(monotone(f)).toBe(true);
    for (let p = 0; p <= 1; p += 0.01) {
      expect(f(p)).toBeGreaterThanOrEqual(0);
      expect(f(p)).toBeLessThanOrEqual(1 + 1e-12);
    }
  });

  it("no interior points is linear", () => {
    expect(compile({ kind: "points", points: [] })(0.37)).toBeCloseTo(0.37, 9);
  });

  it("clamps and handles NaN", () => {
    const f = compile({ kind: "points", points: [[0.5, 0.8]] });
    expect(f(-3)).toBe(0);
    expect(f(Number.NaN)).toBe(0);
    expect(f(4)).toBeCloseTo(1, 9);
  });
});

describe("editing", () => {
  const base: Pt[] = [
    [0.25, 0.4],
    [0.75, 0.8],
  ];

  it("addPoint inserts in order and keeps y within its neighbours", () => {
    const pts = addPoint(base, 0.5, 0.95);
    expect(pts.map((p) => p[0])).toEqual([0.25, 0.5, 0.75]);
    expect(pts[1][1]).toBe(0.8); // clamped down to the next point's y
  });

  it("addPoint refuses points too close to an existing one or past the limit", () => {
    expect(addPoint(base, 0.255, 0.4)).toBe(base);
    let pts: Pt[] = [];
    for (let i = 1; i <= MAX_POINTS + 3; i++) pts = addPoint(pts, i / (MAX_POINTS + 4), i / (MAX_POINTS + 4));
    expect(pts.length).toBe(MAX_POINTS);
  });

  it("movePoint cannot cross neighbours or break monotonicity", () => {
    const pts = movePoint(base, 0, 0.9, 0.1);
    expect(pts[0][0]).toBeLessThan(pts[1][0]);
    expect(pts[0][1]).toBe(0.1);
    const up = movePoint(base, 0, 0.1, 0.99);
    expect(up[0][1]).toBe(0.8);
    expect(movePoint(base, 1, 2, -1)[1]).toEqual([0.98, 0.4]);
  });

  it("editing never mutates its input", () => {
    const copy = JSON.stringify(base);
    addPoint(base, 0.5, 0.6);
    movePoint(base, 0, 0.3, 0.3);
    removePoint(base, 0);
    expect(JSON.stringify(base)).toBe(copy);
  });

  it("sampleExp seeds points that reproduce the exp curve closely", () => {
    const pts = sampleExp(2);
    const f = compile({ kind: "points", points: pts });
    const g = compile({ kind: "exp", k: 2 });
    for (let p = 0; p <= 1; p += 0.05) expect(Math.abs(f(p) - g(p))).toBeLessThan(0.02);
  });
});

describe("isPressureSpec", () => {
  it("accepts valid specs and rejects junk", () => {
    expect(isPressureSpec(DEFAULT_PRESSURE)).toBe(true);
    expect(isPressureSpec({ kind: "points", points: [[0.2, 0.3]] })).toBe(true);
    expect(isPressureSpec({ kind: "exp", k: 99 })).toBe(false);
    expect(isPressureSpec({ kind: "points", points: [[0.5, 0.3], [0.2, 0.4]] })).toBe(false);
    expect(isPressureSpec({ kind: "points", points: [[0.2, 0.5], [0.4, 0.3]] })).toBe(false);
    expect(isPressureSpec(null)).toBe(false);
  });
});

describe("calibrate", () => {
  // Strokes ramp up and down at the ends; the middle is the writer's real pressure.
  const stroke = (level: number, n = 40) =>
    Array.from({ length: n }, (_, i) => level * Math.min(1, (i + 1) / 5, (n - i) / 5));
  const take = (level: number) => [stroke(level), stroke(level * 1.05), stroke(level * 0.95)];

  it("maps each comfortable level onto its target output", () => {
    const r = calibrate({ soft: take(0.15), normal: take(0.3), hard: take(0.5) });
    if (!("points" in r)) throw new Error(r.error);
    const f = compile({ kind: "points", points: r.points });
    expect(f(0.15)).toBeCloseTo(0.3, 2);
    expect(f(0.3)).toBeCloseTo(0.6, 2);
    expect(f(0.5)).toBeCloseTo(0.92, 2);
    expect(monotone(f)).toBe(true);
  });

  it("ignores the ramp at each end of a stroke", () => {
    const r = calibrate({ soft: take(0.2), normal: take(0.4), hard: take(0.6) });
    if (!("points" in r)) throw new Error(r.error);
    expect(r.points[0][0]).toBeCloseTo(0.2, 1);
  });

  it("explains when the three levels overlap", () => {
    const r = calibrate({ soft: take(0.3), normal: take(0.31), hard: take(0.6) });
    expect("error" in r).toBe(true);
  });

  it("explains when there is too little writing", () => {
    const r = calibrate({ soft: [[0.1, 0.1]], normal: take(0.3), hard: take(0.6) });
    expect("error" in r).toBe(true);
  });
});
