import { describe, expect, it } from "vitest";
import { rng } from "../brush/rng";
import { POINT_STRIDE } from "./stroke";
import { handles, holdDetector, moveHandle, recognize, shapePoints, type ShapeSpec } from "./shapes";

type V = [number, number];

/** Points along a parametric path, with ±1.5% of the size as seeded jitter. */
function path(f: (t: number) => V, n = 120, size = 200, seed = "s"): number[] {
  const r = rng(seed);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const [x, y] = f(i / (n - 1));
    out.push(x + (r() - 0.5) * 0.03 * size, y + (r() - 0.5) * 0.03 * size, 0.5, 0, 0, i * 4);
  }
  return out;
}

function poly(pts: V[], n = 160): (t: number) => V {
  const loop = [...pts, pts[0]];
  const seg = loop.length - 1;
  return (t) => {
    const k = Math.min(seg - 1, Math.floor(t * seg));
    const u = t * seg - k;
    return [loop[k][0] + (loop[k + 1][0] - loop[k][0]) * u, loop[k][1] + (loop[k + 1][1] - loop[k][1]) * u];
  };
}

const rad = (d: number) => (d * Math.PI) / 180;

describe("recognize", () => {
  it("line", () => {
    expect(recognize(path((t) => [t * 200, t * 50]))?.kind).toBe("line");
  });

  it("arc", () => {
    const s = recognize(path((t) => [100 * Math.cos(rad(120 * t)), 100 * Math.sin(rad(120 * t))]));
    expect(s?.kind).toBe("arc");
  });

  it("circle, centre and radius within 3%", () => {
    const s = recognize(path((t) => [50 + 100 * Math.cos(2 * Math.PI * t), 80 + 100 * Math.sin(2 * Math.PI * t)])) as Extract<ShapeSpec, { kind: "circle" }>;
    expect(s.kind).toBe("circle");
    expect(Math.abs(s.c[0] - 50)).toBeLessThan(6);
    expect(Math.abs(s.c[1] - 80)).toBeLessThan(6);
    expect(Math.abs(s.r - 100)).toBeLessThan(3);
  });

  it("ellipse 2:1 rotated 30°", () => {
    const a = rad(30);
    const s = recognize(
      path((t) => {
        const x = 120 * Math.cos(2 * Math.PI * t);
        const y = 60 * Math.sin(2 * Math.PI * t);
        return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
      }),
    ) as Extract<ShapeSpec, { kind: "ellipse" }>;
    expect(s.kind).toBe("ellipse");
    const rot = ((s.rx >= s.ry ? s.rot : s.rot + Math.PI / 2) % Math.PI + Math.PI) % Math.PI;
    expect(Math.abs(rot - a)).toBeLessThan(rad(5));
  });

  it("rect rotated 20°", () => {
    const a = rad(20);
    const corners: V[] = ([[-100, -60], [100, -60], [100, 60], [-100, 60]] as V[]).map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
    expect(recognize(path(poly(corners)))?.kind).toBe("rect");
  });

  it("triangle", () => {
    const s = recognize(path(poly([[0, 0], [200, 0], [100, 170]]))) as Extract<ShapeSpec, { kind: "polygon" }>;
    expect(s.kind).toBe("polygon");
    expect(s.pts).toHaveLength(3);
  });

  it("degenerate input", () => {
    expect(recognize([10, 10, 0.5, 0, 0, 0])).toBeNull();
    expect(recognize([10, 10, 0.5, 0, 0, 0, 10, 10, 0.5, 0, 0, 4, 10.5, 10, 0.5, 0, 0, 8])).toBeNull();
    // there and back along a line: "closed", but no area
    expect(recognize(path((t) => [t < 0.5 ? t * 400 : (1 - t) * 400, 0], 120, 200).map((v, i) => (i % 6 === 1 ? 0 : v)))).toBeNull();
  });

  // The 4 ms budget is for real devices; shared CI runners are slower and noisier.
  const LIMIT = import.meta.env.CI ? 12 : 4;
  it(`2,000 points in under ${LIMIT} ms`, () => {
    const pts = path((t) => [100 * Math.cos(2 * Math.PI * t), 100 * Math.sin(2 * Math.PI * t)], 2000);
    const times: number[] = [];
    for (let k = 0; k < 5; k++) {
      const t0 = performance.now();
      recognize(pts);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[2]).toBeLessThan(LIMIT);
  });
});

describe("shapePoints and handles", () => {
  it("no NaN for a zero-radius circle; closed shapes end where they start", () => {
    const p = shapePoints({ kind: "circle", c: [5, 5], r: 0 }, 0.5);
    expect(p.every(Number.isFinite)).toBe(true);
    const q = shapePoints({ kind: "circle", c: [0, 0], r: 50 }, 0.5);
    expect(q.length % POINT_STRIDE).toBe(0);
    expect(q[q.length - POINT_STRIDE]).toBeCloseTo(q[0]);
    expect(q[q.length - POINT_STRIDE + 1]).toBeCloseTo(q[1]);
  });

  it("moving a rect corner keeps the opposite corner", () => {
    const r: ShapeSpec = { kind: "rect", c: [0, 0], w: 200, h: 100, rot: rad(20) };
    const hs = handles(r);
    const moved = moveHandle(r, 0, [hs[0][0] - 30, hs[0][1] - 10]);
    const hs2 = handles(moved);
    expect(hs2[2][0]).toBeCloseTo(hs[2][0]);
    expect(hs2[2][1]).toBeCloseTo(hs[2][1]);
  });

  it("line handles move its ends", () => {
    const l = moveHandle({ kind: "line", a: [0, 0], b: [10, 0] }, 1, [20, 5]);
    expect(l).toEqual({ kind: "line", a: [0, 0], b: [20, 5] });
  });
});

describe("holdDetector", () => {
  it("fires after staying still", () => {
    const h = holdDetector(3, 500);
    expect(h.feed(0, 0, 0)).toBe(false);
    expect(h.feed(1, 1, 300)).toBe(false);
    expect(h.feed(1, 0, 510)).toBe(true);
  });

  it("drifting restarts the clock", () => {
    const h = holdDetector(3, 500);
    h.feed(0, 0, 0);
    h.feed(4, 0, 300);
    expect(h.feed(4, 0, 600)).toBe(false);
    expect(h.feed(4, 0, 810)).toBe(true);
  });
});

describe("rough circles", () => {
  it("a lopsided circle is an ellipse or circle, not an 8-gon", () => {
    // The browser repro: a lagged hand circle whose end overshoots its start.
    const pts = path((t) => {
      const a = 2 * Math.PI * t * 0.93;
      const r = 95 + 12 * Math.sin(3 * a) * (1 - t);
      return [r * Math.cos(a), r * Math.sin(a) * 0.95];
    }, 61, 200, "lag");
    expect(["circle", "ellipse"]).toContain(recognize(pts)?.kind);
  });

  it("a hexagon is still a polygon", () => {
    const hex = Array.from({ length: 6 }, (_, i) => [100 * Math.cos((i * Math.PI) / 3), 100 * Math.sin((i * Math.PI) / 3)] as [number, number]);
    expect(recognize(path(poly(hex), 180))?.kind).toBe("polygon");
  });
});
