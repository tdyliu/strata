import { describe, expect, it } from "vitest";
import { MAX_STAMPS_PER_STROKE, normalize, type BrushDef } from "./def";
import { STAMP_STRIDE, StampEmitter, emitAll, isRibbon } from "./emitter";

const id = (p: number) => p;
const def = (o: object = {}): BrushDef => normalize({ v: 1, ...o })!;
/** POINT_STRIDE (x, y, p, tiltX, tiltY, t) points along a line. */
function line(x0: number, y0: number, x1: number, y1: number, n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    out.push(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 0.6, 0, 0, i * 8);
  }
  return out;
}
const used = (e: StampEmitter) => Array.from(e.stamps.slice(0, e.count * STAMP_STRIDE));

describe("StampEmitter v2", () => {
  it("a piece cut from a stroke keeps its texture: same seed, rng skipped to the piece's first stamp", () => {
    const d = def({ tip: { hardness: 0.5 }, scatter: 1, jitter: { size: 0.5, opacity: 0.5, angle: 0.5 } });
    const whole = emitAll(d, 10, id, "s", line(0, 0, 100, 0, 10));
    const k = 5;
    const x = whole.stamps[k * STAMP_STRIDE];
    const piece = emitAll(d, 10, id, "s", line(x, 0, 100, 0, 7), k);
    // From the piece's second stamp: a stroke's first stamp has no direction to scatter across.
    for (let i = STAMP_STRIDE; i < 8 * STAMP_STRIDE; i++) expect(piece.stamps[i]).toBeCloseTo(whole.stamps[k * STAMP_STRIDE + i], 3);
  });

  it("tilt-following stamps turn the short way across the ±180° wrap", () => {
    const d = def({ tip: { hardness: 0.5, roundness: 0.3 }, angle: { mode: "tilt" } });
    const pts = [0, 0, 0.6, -40, 4, 0, 60, 0, 0.6, -40, -4, 8];
    const e = emitAll(d, 10, id, "s", pts);
    for (let i = 0; i < e.count; i++) {
      const a = e.stamps[i * STAMP_STRIDE + 4];
      expect(Math.abs(Math.atan2(Math.sin(a), Math.cos(a)))).toBeGreaterThan(2.9);
    }
  });

  it("a tap with taper is as visible as without", () => {
    const tap = [5, 5, 0.5, 0, 0, 0];
    const plain = emitAll(def(), 10, id, "s", tap).stamps[2];
    const tapered = emitAll(def({ taper: { in: 3, out: 6 } }), 10, id, "s", tap).stamps[2];
    expect(tapered).toBeGreaterThanOrEqual(0.5 * plain);
  });

  it("a mark shorter than its tapers still reaches half width", () => {
    const pts = line(0, 0, 4, 0, 4);
    const max = (e: StampEmitter) => Math.max(...Array.from({ length: e.count }, (_, i) => e.stamps[i * STAMP_STRIDE + 2]));
    const plain = max(emitAll(def({ tip: { hardness: 0.5 } }), 10, id, "s", pts));
    const tapered = max(emitAll(def({ tip: { hardness: 0.5 }, taper: { in: 3, out: 6 } }), 10, id, "s", pts));
    expect(tapered).toBeGreaterThanOrEqual(0.5 * plain);
  });

  it("a segment spanning float32 range stays bounded and fast", () => {
    const t0 = performance.now();
    const e = emitAll(def({ tip: { hardness: 0.5 } }), 0.1, id, "s", [-3.4e38, 0, 0.5, 0, 0, 0, 3.4e38, 0, 0.5, 0, 0, 8]);
    expect(e.count).toBeLessThanOrEqual(MAX_STAMPS_PER_STROKE);
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it("is deterministic per seed, including jitter and scatter", () => {
    const d = def({ scatter: 1, jitter: { size: 0.5, opacity: 0.5, hue: 0.5, angle: 0.5 } });
    const pts = line(0, 0, 80, 30, 20);
    const a = emitAll(d, 10, id, "s1", pts);
    expect(used(emitAll(d, 10, id, "s1", pts))).toEqual(used(a));
    expect(used(emitAll(d, 10, id, "s2", pts))).not.toEqual(used(a));
  });

  it("a tap leaves a dot even with max taper and stabilizer", () => {
    const d = def({ taper: { in: 200, out: 200 }, stabilizer: { streamline: 1, lag: 50 } });
    const e = emitAll(d, 10, id, "s", [5, 5, 0.5, 0, 0, 0]);
    expect(e.count).toBeGreaterThanOrEqual(1);
    expect(e.stamps[2]).toBeGreaterThan(0);
  });

  it("spaces stamps by spacing Ã— diameter", () => {
    const e = emitAll(def({ spacing: 0.1, tip: { hardness: 0.5 } }), 10, id, "s", line(0, 0, 100, 0, 10));
    for (let i = 1; i < e.count; i++) {
      expect(e.stamps[i * STAMP_STRIDE] - e.stamps[(i - 1) * STAMP_STRIDE]).toBeCloseTo(1, 3);
    }
  });

  it("never exceeds the stamp cap", () => {
    const e = emitAll(def({ spacing: 0.02 }), 0.1, id, "s", line(0, 0, 1e6, 0, 1));
    expect(e.count).toBeLessThanOrEqual(MAX_STAMPS_PER_STROKE);
    expect(e.count).toBeGreaterThan(1000);
  });

  it("tapers both ends", () => {
    const e = emitAll(def({ taper: { in: 20, out: 20 } }), 10, id, "s", line(0, 0, 200, 0, 40));
    const r = (i: number) => e.stamps[i * STAMP_STRIDE + 2];
    const mid = r(Math.floor(e.count / 2));
    expect(r(0)).toBeLessThan(mid * 0.1);
    expect(r(e.count - 1)).toBeLessThan(mid * 0.1);
  });

  it("lag trails the input until finish", () => {
    const e = new StampEmitter(def({ stabilizer: { streamline: 0, lag: 10 } }), 4, id, "s");
    for (let x = 0; x <= 30; x++) e.add(x, 0, 0.5, 0, 0, x * 8);
    expect(e.stamps[(e.count - 1) * STAMP_STRIDE]).toBeLessThanOrEqual(20 + 1e-3);
    e.finish();
    expect(e.stamps[(e.count - 1) * STAMP_STRIDE]).toBeGreaterThan(29.5);
  });

  it("follow angle points along the stroke", () => {
    const e = emitAll(def({ angle: { mode: "follow", deg: 0 } }), 10, id, "s", line(0, 0, 0, 50, 5));
    expect(e.stamps[(e.count - 1) * STAMP_STRIDE + 4]).toBeCloseTo(Math.PI / 2, 3);
  });

  it("pressure size dynamics scale the radius", () => {
    const d = def({ dynamics: { size: { input: "pressure", curve: { kind: "exp", k: 0 }, min: 0.2 } } });
    const lo = emitAll(d, 10, id, "s", [0, 0, 0, 0, 0, 0]);
    const hi = emitAll(d, 10, id, "s", [0, 0, 1, 0, 0, 0]);
    expect(lo.stamps[2]).toBeCloseTo(1);
    expect(hi.stamps[2]).toBeCloseTo(5);
  });

  it("clone is independent, including its random sequence", () => {
    const d = def({ jitter: { size: 1, opacity: 0, hue: 0, angle: 0 } });
    const pts = line(0, 0, 100, 0, 20);
    const ref = emitAll(d, 10, id, "s", pts);
    const e = new StampEmitter(d, 10, id, "s");
    const half = Math.floor(pts.length / 12) * 6;
    for (let i = 0; i < half; i += 6) e.add(pts[i], pts[i + 1], pts[i + 2], 0, 0, pts[i + 5]);
    const c = e.clone();
    c.add(500, 500, 1, 0, 0, 999);
    for (let i = half; i < pts.length; i += 6) e.add(pts[i], pts[i + 1], pts[i + 2], 0, 0, pts[i + 5]);
    e.finish();
    expect(used(e)).toEqual(used(ref));
  });

  it("bbox contains every stamp disc", () => {
    const e = emitAll(def({ scatter: 2 }), 10, id, "s", line(0, 0, 60, 40, 12));
    for (let i = 0; i < e.count; i++) {
      const [x, y, r] = e.stamps.slice(i * STAMP_STRIDE, i * STAMP_STRIDE + 3);
      expect(x - r).toBeGreaterThanOrEqual(e.bbox[0]);
      expect(y + r).toBeLessThanOrEqual(e.bbox[3]);
    }
  });
});

describe("ribbon mode", () => {
  const pen = () => def({ dynamics: { size: { input: "pressure", curve: { kind: "exp", k: 0 }, min: 0.2 } } });

  it("isRibbon only for hard round unjittered brushes", () => {
    expect(isRibbon(def())).toBe(true);
    expect(isRibbon(def({ scatter: 0.1 }))).toBe(false);
    expect(isRibbon(def({ jitter: { size: 0.1 } }))).toBe(false);
    expect(isRibbon(def({ buildup: true }))).toBe(false);
    expect(isRibbon(def({ tip: { image: "a".repeat(64) } }))).toBe(false);
    expect(isRibbon(def({ tip: { hardness: 0.5 } }))).toBe(false);
    expect(isRibbon(def({ grain: { mode: "stamped", strength: 0.5 } }))).toBe(false);
  });

  it("a 300-unit pen stroke emits at most 400 nodes", () => {
    const pts: number[] = [];
    for (let i = 0; i < 200; i++) pts.push(i * 1.5, Math.sin(i / 10) * 30, 0.6, 0, 0, i * 8);
    const e = emitAll(pen(), 4, id, "s", pts);
    expect(e.ribbon).toBe(true);
    expect(e.count).toBeLessThanOrEqual(400);
  });

  it("puts a node exactly on each corner", () => {
    const e = emitAll(pen(), 4, id, "s", [0, 0, 0.5, 0, 0, 0, 50, 0, 0.5, 0, 0, 8, 50, 50, 0.5, 0, 0, 16]);
    const nodes = Array.from({ length: e.count }, (_, i) => [e.stamps[i * STAMP_STRIDE], e.stamps[i * STAMP_STRIDE + 1]]);
    expect(nodes.some(([x, y]) => Math.abs(x - 50) < 1e-4 && Math.abs(y) < 1e-4)).toBe(true);
  });

  it("nodes are at most 4r apart", () => {
    const e = emitAll(pen(), 4, id, "s", line(0, 0, 300, 0, 3));
    for (let i = 1; i < e.count; i++) {
      const gap = e.stamps[i * STAMP_STRIDE] - e.stamps[(i - 1) * STAMP_STRIDE];
      expect(gap).toBeLessThanOrEqual(4 * e.stamps[(i - 1) * STAMP_STRIDE + 2] + 1e-3);
    }
  });
});

describe("spacing across short segments", () => {
  it("keeps even spacing when each segment is shorter than a step", () => {
    const e = new StampEmitter(def({ spacing: 0.5, tip: { hardness: 0.5 } }), 10, id, "s"); // step 5
    for (let x = 0; x <= 40; x += 0.7) e.add(x, 0, 0.5, 0, 0, x * 8);
    for (let i = 1; i < e.count; i++) {
      expect(e.stamps[i * STAMP_STRIDE] - e.stamps[(i - 1) * STAMP_STRIDE]).toBeCloseTo(5, 3);
    }
    expect(e.count).toBeGreaterThan(6);
  });
});

describe("smoothing (streamline)", () => {
  it("flattens a shaky line, and re-emitting the same points with another setting changes it", () => {
    const pts: number[] = [];
    for (let i = 0; i <= 60; i++) pts.push(i * 2, i % 2 ? 3 : -3, 0.5, 0, 0, i * 8); // ±3 shake
    const wobble = (streamline: number) => {
      const e = emitAll(def({ stabilizer: { streamline, lag: 0 } }), 4, id, "s", pts);
      let max = 0;
      for (let i = 0; i < e.count; i++) {
        const x = e.stamps[i * STAMP_STRIDE];
        if (x > 50 && x < 90) max = Math.max(max, Math.abs(e.stamps[i * STAMP_STRIDE + 1]));
      }
      return max;
    };
    expect(wobble(0)).toBeGreaterThan(2.5);
    expect(wobble(0.8)).toBeLessThan(wobble(0) / 2);
    expect(wobble(1)).toBeLessThan(wobble(0.8));
  });
});

describe("repeated points", () => {
  it("add no stamps when the pen hasn't moved", () => {
    const e = new StampEmitter(def({ tip: { hardness: 0.5 } }), 10, id, "s");
    e.add(5, 5, 0.5, 0, 0, 0);
    for (let t = 1; t < 20; t++) e.add(5, 5, 0.5, 0, 0, t);
    expect(e.count).toBe(1);
  });
});
