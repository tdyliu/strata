import { POINT_STRIDE } from "./stroke";

export type Vec2 = [number, number];

/** A snapped shape's parameters, in page-local units. */
export type ShapeSpec =
  | { kind: "line"; a: Vec2; b: Vec2 }
  | { kind: "arc"; a: Vec2; m: Vec2; b: Vec2 }
  | { kind: "circle"; c: Vec2; r: number }
  | { kind: "ellipse"; c: Vec2; rx: number; ry: number; rot: number }
  | { kind: "rect"; c: Vec2; w: number; h: number; rot: number }
  | { kind: "polygon"; pts: Vec2[] };

/** What a recogniser sees: the stroke's points (x, y only), and facts about them. */
export interface FitInput {
  xy: Vec2[];
  closed: boolean;
  /** Bounding-box diagonal: errors and thresholds are fractions of it. */
  D: number;
  /** Path length. */
  L: number;
}

export interface ShapeFitter {
  kind: string;
  /** A fit, with its RMS error as a fraction of D, or null if this shape doesn't fit. */
  fit(input: FitInput): { spec: ShapeSpec; error: number } | null;
}

const fitters: ShapeFitter[] = [];

/** Adds a recogniser. Built-ins register through this too, so a plugin's shapes compete on equal terms. */
export function registerShape(f: ShapeFitter) {
  fitters.push(f);
}

// ---- geometry helpers ----------------------------------------------------

const dist = (a: Vec2, b: Vec2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const rotate = ([x, y]: Vec2, a: number): Vec2 => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
const add = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
}

/** Kåsa least-squares circle: centre and radius, or null if the points are collinear. */
function fitCircle(xy: Vec2[]): { c: Vec2; r: number; rms: number } | null {
  let mx = 0, my = 0;
  for (const [x, y] of xy) {
    mx += x;
    my += y;
  }
  mx /= xy.length;
  my /= xy.length;
  // Centred: solve [Suu Suv; Suv Svv] [uc vc] = 0.5 [Suuu+Suvv; Svvv+Svuu]
  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of xy) {
    const u = x - mx, v = y - my;
    suu += u * u; suv += u * v; svv += v * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9 * (suu + svv) ** 2) return null;
  const bu = 0.5 * (suuu + suvv), bv = 0.5 * (svvv + svuu);
  const uc = (bu * svv - bv * suv) / det, vc = (bv * suu - bu * suv) / det;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / xy.length);
  const c: Vec2 = [uc + mx, vc + my];
  let e = 0;
  for (const p of xy) e += (dist(p, c) - r) ** 2;
  return { c, r, rms: Math.sqrt(e / xy.length) };
}

/** Ramer–Douglas–Peucker on an open polyline; returns kept indices. */
function rdp(xy: Vec2[], i0: number, i1: number, eps: number, out: number[]) {
  let far = -1, fd = eps;
  for (let i = i0 + 1; i < i1; i++) {
    const d = segDist(xy[i], xy[i0], xy[i1]);
    if (d > fd) [far, fd] = [i, d];
  }
  if (far < 0) return;
  rdp(xy, i0, far, eps, out);
  out.push(far);
  rdp(xy, far, i1, eps, out);
}

/** Corners of a closed loop, with nearly straight ones (within 20° of 180°) removed. */
function corners(xy: Vec2[], eps: number): Vec2[] {
  let far = 0;
  for (let i = 1; i < xy.length; i++) if (dist(xy[i], xy[0]) > dist(xy[far], xy[0])) far = i;
  const loop = [...xy, xy[0]];
  const idx = [0];
  rdp(loop, 0, far, eps, idx);
  idx.push(far);
  rdp(loop, far, loop.length - 1, eps, idx);
  let pts = idx.map((i) => loop[i]);
  for (let changed = true; changed && pts.length > 2; ) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[(i + pts.length - 1) % pts.length], q = pts[i], n = pts[(i + 1) % pts.length];
      if (Math.abs(Math.PI - turn(p, q, n)) < (20 * Math.PI) / 180 || dist(p, q) < eps / 2) {
        pts = pts.filter((_, k) => k !== i);
        changed = true;
        break;
      }
    }
  }
  return pts;
}

/** Interior angle at q between p and n (0..π). */
function turn(p: Vec2, q: Vec2, n: Vec2): number {
  const a = sub(p, q), b = sub(n, q);
  const c = (a[0] * b[0] + a[1] * b[1]) / ((Math.hypot(...a) * Math.hypot(...b)) || 1);
  return Math.acos(Math.max(-1, Math.min(1, c)));
}

/** RMS distance from the points to a closed polygon, and their mean signed offset (positive = outside). */
function loopFit(xy: Vec2[], pts: Vec2[]): { rms: number; bulge: number } {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const out = area > 0 ? -1 : 1; // the interior is on the side the winding turns toward
  let e = 0, sgn = 0;
  for (const p of xy) {
    let d = Infinity, k = 0;
    for (let i = 0; i < pts.length; i++) {
      const di = segDist(p, pts[i], pts[(i + 1) % pts.length]);
      if (di < d) [d, k] = [di, i];
    }
    const a = pts[k], b = pts[(k + 1) % pts.length];
    const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    sgn += Math.sign(cross) * out * d;
    e += d * d;
  }
  return { rms: Math.sqrt(e / xy.length), bulge: sgn / xy.length };
}

// ---- built-in recognisers ----------------------------------------------------

registerShape({
  kind: "line",
  fit({ xy, closed, D }) {
    if (closed) return null;
    const a = xy[0], b = xy[xy.length - 1];
    let max = 0, e = 0;
    for (const p of xy) {
      const d = segDist(p, a, b);
      max = Math.max(max, d);
      e += d * d;
    }
    // A hold means the user wants a clean shape: an open stroke that is nothing else is still a line.
    const error = Math.sqrt(e / xy.length) / D;
    return { spec: { kind: "line", a, b }, error: max < 0.06 * D ? error : error + 1 };
  },
});

registerShape({
  kind: "arc",
  fit({ xy, closed, D, L }) {
    if (closed) return null;
    const c = fitCircle(xy);
    if (!c || c.rms >= 0.04 * c.r) return null;
    let s = 0, m = xy[0];
    for (let i = 1; i < xy.length && s < L / 2; i++) {
      s += dist(xy[i], xy[i - 1]);
      m = xy[i];
    }
    return { spec: { kind: "arc", a: xy[0], m, b: xy[xy.length - 1] }, error: c.rms / D };
  },
});

registerShape({
  kind: "polygon",
  fit({ xy, closed, D }) {
    if (!closed) return null;
    const pts = corners(xy, 0.06 * D);
    if (pts.length < 3 || pts.length > 8) return null;
    const { rms, bulge } = loopFit(xy, pts);
    const error = rms / D;
    // A rough circle also fits a 5–8 sided polygon, but its points bow outward along every edge;
    // a drawn polygon's points scatter to both sides of each edge.
    if (error >= 0.03 || bulge > 0.5 * rms) return null;
    if (pts.length === 4 && pts.every((q, i) => Math.abs(turn(pts[(i + 3) % 4], q, pts[(i + 1) % 4]) - Math.PI / 2) < (15 * Math.PI) / 180)) {
      const c: Vec2 = [(pts[0][0] + pts[1][0] + pts[2][0] + pts[3][0]) / 4, (pts[0][1] + pts[1][1] + pts[2][1] + pts[3][1]) / 4];
      const s0 = dist(pts[0], pts[1]) + dist(pts[2], pts[3]);
      const s1 = dist(pts[1], pts[2]) + dist(pts[3], pts[0]);
      const long = s0 >= s1 ? sub(pts[1], pts[0]) : sub(pts[2], pts[1]);
      return { spec: { kind: "rect", c, w: Math.max(s0, s1) / 2, h: Math.min(s0, s1) / 2, rot: Math.atan2(long[1], long[0]) }, error };
    }
    return { spec: { kind: "polygon", pts }, error };
  },
});

registerShape({
  kind: "ellipse",
  fit({ xy, closed, D }) {
    if (!closed) return null;
    let mx = 0, my = 0;
    for (const [x, y] of xy) {
      mx += x;
      my += y;
    }
    mx /= xy.length;
    my /= xy.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const [x, y] of xy) {
      sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2;
    }
    sxx /= xy.length; sxy /= xy.length; syy /= xy.length;
    const rot = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const tr = (sxx + syy) / 2, df = Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy);
    const rx = Math.sqrt(2 * (tr + df)), ry = Math.sqrt(2 * Math.max(0, tr - df));
    if (ry < 0.02 * D) return null; // collinear: no area
    const c: Vec2 = [mx, my];
    if (ry / rx > 0.85) {
      let r = 0;
      for (const p of xy) r += dist(p, c);
      r /= xy.length;
      let e = 0;
      for (const p of xy) e += (dist(p, c) - r) ** 2;
      const error = Math.sqrt(e / xy.length) / D;
      return error < 0.05 ? { spec: { kind: "circle", c, r }, error } : null;
    }
    let e = 0;
    const k = (rx + ry) / 2;
    for (const p of xy) {
      const [u, v] = rotate(sub(p, c), -rot);
      e += ((Math.hypot(u / rx, v / ry) - 1) * k) ** 2;
    }
    const error = Math.sqrt(e / xy.length) / D;
    return error < 0.05 ? { spec: { kind: "ellipse", c, rx, ry, rot }, error } : null;
  },
});

/** The best shape for a held stroke, or null if none fits well. */
export function recognize(points: number[]): ShapeSpec | null {
  const xy: Vec2[] = [];
  for (let i = 0; i + 1 < points.length; i += POINT_STRIDE) {
    const p: Vec2 = [points[i], points[i + 1]];
    if (!xy.length || dist(p, xy[xy.length - 1]) > 1e-6) xy.push(p);
  }
  if (xy.length < 3) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, L = 0;
  xy.forEach((p, i) => {
    x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
    if (i) L += dist(p, xy[i - 1]);
  });
  const D = Math.hypot(x1 - x0, y1 - y0);
  if (D < 4) return null;
  const input: FitInput = { xy, D, L, closed: dist(xy[0], xy[xy.length - 1]) < 0.15 * L };
  let best: { spec: ShapeSpec; error: number } | null = null;
  for (const f of fitters) {
    const r = f.fit(input);
    if (r && (!best || r.error < best.error)) best = r;
  }
  return best?.spec ?? null;
}

// ---- generating points ----------------------------------------------------

const MAX_POINTS = 4000;

/** Corners of a rect: local (-w/2,-h/2), (w/2,-h/2), (w/2,h/2), (-w/2,h/2), rotated about the centre. */
function rectCorners(s: Extract<ShapeSpec, { kind: "rect" }>): Vec2[] {
  const hw = s.w / 2, hh = s.h / 2;
  return ([[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as Vec2[]).map((p) => add(s.c, rotate(p, s.rot)));
}

/** Circle through three points, or null if they are collinear. */
function circle3(a: Vec2, b: Vec2, c: Vec2): { c: Vec2; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a[0] ** 2 + a[1] ** 2, b2 = b[0] ** 2 + b[1] ** 2, c2 = c[0] ** 2 + c[1] ** 2;
  const o: Vec2 = [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
  return { c: o, r: dist(o, a) };
}

/** The shape's outline as a path of positions (closed shapes repeat their start). */
function outline(s: ShapeSpec, spacing: number): Vec2[] {
  const n = (len: number) => Math.max(2, Math.min(MAX_POINTS, Math.ceil(len / spacing) + 1));
  const loop = (pts: Vec2[]) => {
    const out: Vec2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const k = n(dist(a, b)) - 1;
      for (let j = 0; j < k; j++) out.push([a[0] + ((b[0] - a[0]) * j) / k, a[1] + ((b[1] - a[1]) * j) / k]);
    }
    out.push(pts[0]);
    return out;
  };
  switch (s.kind) {
    case "line": {
      const k = n(dist(s.a, s.b));
      return Array.from({ length: k }, (_, i) => [s.a[0] + ((s.b[0] - s.a[0]) * i) / (k - 1), s.a[1] + ((s.b[1] - s.a[1]) * i) / (k - 1)]);
    }
    case "arc": {
      const c = circle3(s.a, s.m, s.b);
      if (!c) return outline({ kind: "line", a: s.a, b: s.b }, spacing);
      const ang = (p: Vec2) => Math.atan2(p[1] - c.c[1], p[0] - c.c[0]);
      const a0 = ang(s.a);
      const ccw = (x: number) => ((x - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      let sweep = ccw(ang(s.b));
      if (ccw(ang(s.m)) > sweep) sweep -= 2 * Math.PI; // the middle point says which way round
      const k = n(Math.abs(sweep) * c.r);
      return Array.from({ length: k }, (_, i) => add(c.c, rotate([c.r, 0], a0 + (sweep * i) / (k - 1))));
    }
    case "circle":
    case "ellipse": {
      const rx = s.kind === "circle" ? s.r : s.rx, ry = s.kind === "circle" ? s.r : s.ry, rot = s.kind === "circle" ? 0 : s.rot;
      const per = Math.PI * (3 * (rx + ry) - Math.sqrt(Math.max(0, (3 * rx + ry) * (rx + 3 * ry)))); // Ramanujan
      const k = Math.max(9, n(per));
      const out: Vec2[] = Array.from({ length: k - 1 }, (_, i) => {
        const t = (2 * Math.PI * i) / (k - 1);
        return add(s.c, rotate([rx * Math.cos(t), ry * Math.sin(t)], rot));
      });
      out.push(out[0]);
      return out;
    }
    case "rect":
      return loop(rectCorners(s));
    case "polygon":
      return loop(s.pts);
  }
}

/** Stroke points (POINT_STRIDE) along the shape at even pressure; t advances 4 ms per point. */
export function shapePoints(s: ShapeSpec, pressure: number, spacing = 2): number[] {
  const out: number[] = [];
  outline(s, Math.max(0.5, spacing)).forEach(([x, y], i) => {
    out.push(Number.isFinite(x) ? x : 0, Number.isFinite(y) ? y : 0, pressure, 0, 0, i * 4);
  });
  return out;
}

/** Drag handles, page-local. Rects add a rotate handle 24 units above the top edge. */
export function handles(s: ShapeSpec): Vec2[] {
  switch (s.kind) {
    case "line":
      return [s.a, s.b];
    case "arc":
      return [s.a, s.m, s.b];
    case "circle":
      return [s.c, [s.c[0] + s.r, s.c[1]]];
    case "ellipse":
      return [s.c, add(s.c, rotate([s.rx, 0], s.rot)), add(s.c, rotate([0, s.ry], s.rot))];
    case "rect":
      return [...rectCorners(s), add(s.c, rotate([0, -s.h / 2 - 24], s.rot))];
    case "polygon":
      return s.pts;
  }
}

/** The shape with handle i dragged to `to`. */
export function moveHandle(s: ShapeSpec, i: number, to: Vec2): ShapeSpec {
  switch (s.kind) {
    case "line":
      return i === 0 ? { ...s, a: to } : { ...s, b: to };
    case "arc":
      return { ...s, [(["a", "m", "b"] as const)[i]]: to };
    case "circle":
      return i === 0 ? { ...s, c: to } : { ...s, r: dist(s.c, to) };
    case "ellipse":
      if (i === 0) return { ...s, c: to };
      if (i === 1) return { ...s, rx: dist(s.c, to), rot: Math.atan2(to[1] - s.c[1], to[0] - s.c[0]) };
      return { ...s, ry: dist(s.c, to) };
    case "rect": {
      if (i === 4) return { ...s, rot: Math.atan2(to[1] - s.c[1], to[0] - s.c[0]) + Math.PI / 2 };
      const opp = rectCorners(s)[(i + 2) % 4];
      const v = rotate(sub(to, opp), -s.rot);
      return { ...s, w: Math.abs(v[0]), h: Math.abs(v[1]), c: add(opp, rotate([v[0] / 2, v[1] / 2], s.rot)) };
    }
    case "polygon":
      return { ...s, pts: s.pts.map((p, k) => (k === i ? to : p)) };
  }
}

/** The shape under an affine map (column-major 3×3), for moving a selection. */
export function transformShape(s: ShapeSpec, m: ArrayLike<number>): ShapeSpec {
  const f = ([x, y]: Vec2): Vec2 => [m[0] * x + m[3] * y + m[6], m[1] * x + m[4] * y + m[7]];
  const k = Math.sqrt(Math.abs(m[0] * m[4] - m[1] * m[3]));
  const da = Math.atan2(m[1], m[0]);
  switch (s.kind) {
    case "line":
      return { ...s, a: f(s.a), b: f(s.b) };
    case "arc":
      return { ...s, a: f(s.a), m: f(s.m), b: f(s.b) };
    case "circle":
      return { ...s, c: f(s.c), r: s.r * k };
    case "ellipse":
      return { ...s, c: f(s.c), rx: s.rx * k, ry: s.ry * k, rot: s.rot + da };
    case "rect":
      return { ...s, c: f(s.c), w: s.w * k, h: s.h * k, rot: s.rot + da };
    case "polygon":
      return { ...s, pts: s.pts.map(f) };
  }
}

/** True once the pointer has stayed within `px` of where it settled for `ms`. */
export function holdDetector(px: number, ms: number) {
  let ax = NaN, ay = NaN, t0 = 0;
  return {
    feed(x: number, y: number, t: number): boolean {
      if (!(Math.hypot(x - ax, y - ay) <= px)) {
        ax = x;
        ay = y;
        t0 = t;
      }
      return t - t0 >= ms;
    },
  };
}
