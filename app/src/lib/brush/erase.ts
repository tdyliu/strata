import { POINT_STRIDE } from "../ink/stroke";

const S = POINT_STRIDE;
const EPS = 1e-6;

/** Parameter interval [lo, hi] of segment p→q inside the capsule a→b of radius rad, or null. */
function inside(px: number, py: number, qx: number, qy: number, ax: number, ay: number, bx: number, by: number, rad: number): [number, number] | null {
  const dx = qx - px;
  const dy = qy - py;
  let lo = Infinity;
  let hi = -Infinity;
  // The capsule is convex, so its intersection with a line is one interval: the union of
  // the intervals through its end discs and its middle rectangle.
  const disc = (cx: number, cy: number) => {
    const fx = px - cx;
    const fy = py - cy;
    const A = dx * dx + dy * dy;
    const B = 2 * (fx * dx + fy * dy);
    const C = fx * fx + fy * fy - rad * rad;
    if (A < EPS) {
      if (C < 0) [lo, hi] = [Math.min(lo, 0), Math.max(hi, 1)];
      return;
    }
    const D = B * B - 4 * A * C;
    if (D <= 0) return;
    const r = Math.sqrt(D);
    lo = Math.min(lo, (-B - r) / (2 * A));
    hi = Math.max(hi, (-B + r) / (2 * A));
  };
  disc(ax, ay);
  disc(bx, by);
  const ux = bx - ax;
  const uy = by - ay;
  const L = Math.hypot(ux, uy);
  if (L > EPS) {
    // Rectangle: 0 < along < L and |across| < rad, clipped as two slabs.
    let t0 = -Infinity;
    let t1 = Infinity;
    const slab = (v0: number, dv: number, min: number, max: number) => {
      if (Math.abs(dv) < EPS) {
        if (v0 <= min || v0 >= max) t0 = Infinity;
        return;
      }
      const a = (min - v0) / dv;
      const b = (max - v0) / dv;
      t0 = Math.max(t0, Math.min(a, b));
      t1 = Math.min(t1, Math.max(a, b));
    };
    const nx = ux / L;
    const ny = uy / L;
    slab((px - ax) * nx + (py - ay) * ny, dx * nx + dy * ny, 0, L);
    slab(-(px - ax) * ny + (py - ay) * nx, -dx * ny + dy * nx, -rad, rad);
    if (t0 < t1) [lo, hi] = [Math.min(lo, t0), Math.max(hi, t1)];
  }
  lo = Math.max(lo, 0);
  hi = Math.min(hi, 1);
  return lo < hi || (lo === hi && dx === 0 && dy === 0) ? [lo, hi] : null;
}

function lerp(pts: ArrayLike<number>, i: number, t: number): number[] {
  const o = i * S;
  const r = new Array<number>(S);
  for (let k = 0; k < S; k++) r[k] = pts[o + k] + (pts[o + S + k] - pts[o + k]) * t;
  return r;
}

function point(pts: ArrayLike<number>, i: number): number[] {
  return Array.prototype.slice.call(pts, i * S, i * S + S);
}

/** Removes the parts of a stroke's input polyline within `rad` of segment a→b (page-local). Returns the surviving runs (POINT_STRIDE arrays, ≥2 points each, or 1 point if the original was a dot). New end points are interpolated at the cut (pressure, tilt, t lerped). */
export function cutStroke(points: ArrayLike<number>, ax: number, ay: number, bx: number, by: number, rad: number): number[][] | null {
  const n = Math.floor(points.length / S);
  if (n === 0) return null;
  if (n === 1) return inside(points[0], points[1], points[0], points[1], ax, ay, bx, by, rad) ? [] : null;
  const runs: number[][] = [];
  let cur: number[] | null = point(points, 0);
  let cut = false;
  for (let i = 0; i < n - 1; i++) {
    const o = i * S;
    const iv = inside(points[o], points[o + 1], points[o + S], points[o + S + 1], ax, ay, bx, by, rad);
    if (!iv) {
      (cur ??= point(points, i)).push(...point(points, i + 1));
      continue;
    }
    cut = true;
    const [lo, hi] = iv;
    if (cur && lo > EPS) cur.push(...lerp(points, i, lo));
    if (cur) runs.push(cur);
    cur = null;
    if (hi < 1 - EPS) cur = [...lerp(points, i, hi), ...point(points, i + 1)];
  }
  if (!cut) return null;
  if (cur) runs.push(cur);
  return runs.filter((r) => r.length >= 2 * S);
}

/** Arc length from a polyline's start to (x, y), a point on it (such as a cut piece's first point). */
export function arcTo(points: ArrayLike<number>, x: number, y: number): number {
  let len = 0, best = Infinity, at = 0;
  for (let i = 0; i + 2 * POINT_STRIDE <= points.length; i += POINT_STRIDE) {
    const ax = points[i], ay = points[i + 1], bx = points[i + POINT_STRIDE], by = points[i + POINT_STRIDE + 1];
    const dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy);
    const t = l > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / (l * l))) : 0;
    const d = Math.hypot(ax + dx * t - x, ay + dy * t - y);
    if (d < best) (best = d), (at = len + l * t);
    len += l;
  }
  return at;
}
