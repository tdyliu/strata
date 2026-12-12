import { POINT_STRIDE } from "../ink/stroke";
import { MAX_STAMPS_PER_STROKE, type BrushDef } from "./def";
import { compileDyn, type DynFn, type Sample } from "./dynamics";
import { Rng } from "./rng";

/** Per stamp: x, y, r (world), a (0..1), angle (rad), hue (turns offset). */
export const STAMP_STRIDE = 6;
const MIN_STEP = 0.05;
/** Random values each stamp draws (size, opacity, hue, angle, scatter). */
const RNG_PER_STAMP = 5;
/** Interpolates an angle the short way round. */
const lerpAngle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Radius multiplier for a stamp `d` world units from a stroke end, with a taper of length `len`.
 * Must stay above 0 so a tap still leaves a dot, and reach 1 at d >= len.
 */
export function taperFactor(d: number, len: number): number {
  if (len <= 0 || d >= len) return 1;
  const t = Math.max(0, d / len);
  return 0.05 + 0.95 * t * t * (3 - 2 * t); // smoothstep: soft point, never zero
}

/**
 * Hard, round, unjittered brushes render as tapered capsules between sparse nodes
 * instead of dense stamps: about 7× less memory and fill for pens.
 */
export function isRibbon(def: BrushDef): boolean {
  const j = def.jitter;
  return (
    def.tip.image === null &&
    def.tip.hardness >= 0.95 &&
    def.tip.roundness === 1 &&
    def.scatter === 0 &&
    j.size + j.opacity + j.hue + j.angle === 0 &&
    !def.buildup &&
    !(def.grain.mode === "stamped" && def.grain.strength > 0)
  );
}

/** Turns raw input points into stamps: stabilizer → spacing → dynamics → jitter/scatter → taper. */
/** Device setting: curve between pen samples, so a fast arc isn't drawn as a polygon. Costs a few more stamps. */
export const emitterOptions = { smooth: true };
/** Longest straight piece a smoothed segment is cut into, in px. */
const SMOOTH_STEP = 1.5;

export class StampEmitter {
  /** Stamps are capsule nodes (see isRibbon). */
  readonly ribbon: boolean;
  stamps = new Float32Array(256 * STAMP_STRIDE);
  count = 0;
  bbox = new Float32Array([Infinity, Infinity, -Infinity, -Infinity]);
  /** Arc length at each stamp, for taper-out. */
  private dist = new Float32Array(256);
  private len = 0;
  private stepMul = 1;
  private carry = 0;
  private started = false;
  private finished = false;
  // Brush position (after stabilizer) and its smoothed input.
  private bx = 0;
  private by = 0;
  private ex = 0;
  private ey = 0;
  // Params at the last brush position.
  private lr = 0;
  private la = 0;
  private lh = 0;
  private lang = 0;
  // Last raw input, for velocity and finish().
  private raw = [0, 0, 0, 0, 0, 0];
  private rng: Rng;
  private size: DynFn;
  private alpha: DynFn;
  private hue: DynFn;

  constructor(
    readonly def: BrushDef,
    readonly diameter: number,
    pressure: (p: number) => number,
    seed: string,
    /** Stamps of the original stroke before this one: a cut piece keeps its texture. */
    skip = 0,
  ) {
    this.ribbon = isRibbon(def);
    const d = def.dynamics;
    this.size = compileDyn(d.size, pressure);
    const op = compileDyn(d.opacity, pressure);
    const fl = compileDyn(d.flow, pressure);
    this.alpha = (s) => def.flow * op(s) * fl(s);
    this.hue = compileDyn(d.hue, pressure);
    this.rng = new Rng(seed);
    this.rng.skip(skip * RNG_PER_STAMP);
  }

  // The two inputs before the last, for the curve's tangent.
  private prev: number[] | null = null;

  add(x: number, y: number, p: number, tiltX: number, tiltY: number, t: number): void {
    if (this.finished) return;
    const [x1, y1, p1, tx1, ty1, t1] = this.raw, b = this.prev;
    const d = Math.hypot(x - x1, y - y1);
    const n = emitterOptions.smooth && b && this.started ? Math.min(Math.floor(d / SMOOTH_STEP), 16) : 0;
    if (b && n > 1) {
      // Hermite from the last input to this one: the tangent there is centred (it knows both
      // neighbours), the tangent here looks back. Nothing waits for the next sample, so no lag.
      const m1x = (x - b[0]) / 2, m1y = (y - b[1]) / 2, m2x = x - x1, m2y = y - y1;
      for (let i = 1; i < n; i++) {
        const u = i / n, u2 = u * u, u3 = u2 * u;
        const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = 3 * u2 - 2 * u3, h11 = u3 - u2;
        this.addPoint(
          h00 * x1 + h10 * m1x + h01 * x + h11 * m2x,
          h00 * y1 + h10 * m1y + h01 * y + h11 * m2y,
          lerp(p1, p, u), lerp(tx1, tiltX, u), lerp(ty1, tiltY, u), lerp(t1, t, u),
        );
      }
    }
    if (this.started) this.prev = [x1, y1]; // the real input, not the last in-between point
    this.addPoint(x, y, p, tiltX, tiltY, t);
  }

  private addPoint(x: number, y: number, p: number, tiltX: number, tiltY: number, t: number): void {
    const [px, py, , , , pt] = this.raw;
    const vel = this.started ? Math.min(1, Math.hypot(x - px, y - py) / Math.max(t - pt, 1) / 2) : 0;
    this.raw = [x, y, p, tiltX, tiltY, t];
    const s: Sample = { p, tilt: Math.min(1, Math.hypot(tiltX, tiltY) / 70), vel };
    const tiltAng = Math.atan2(tiltY, tiltX);
    if (!this.started) {
      this.started = true;
      this.bx = this.ex = x;
      this.by = this.ey = y;
      this.params(s, tiltAng);
      this.push(x, y, this.lr, this.la, this.angleAt(0, 0), this.lh, 0, 0);
      return;
    }
    const w = 1 - this.def.stabilizer.streamline * 0.9;
    this.ex += w * (x - this.ex);
    this.ey += w * (y - this.ey);
    const lag = this.def.stabilizer.lag;
    const d = Math.hypot(this.ex - this.bx, this.ey - this.by);
    if (d <= lag || d < 1e-6) return;
    const k = (d - lag) / d;
    this.segment(this.bx + (this.ex - this.bx) * k, this.by + (this.ey - this.by) * k, s, tiltAng);
  }

  /** Draws the brush to the last real input point, then tapers the tail. Idempotent. */
  finish(): void {
    if (this.finished || !this.started) return;
    const [x, y, p, tx, ty] = this.raw;
    if (Math.hypot(x - this.bx, y - this.by) > 1e-6) {
      this.segment(x, y, { p, tilt: Math.min(1, Math.hypot(tx, ty) / 70), vel: 0 }, Math.atan2(ty, tx));
    }
    // Tapers never take more than half the stroke each, so a tap or a short mark stays visible.
    // Taper-in was applied live at full length; rescale it to the shortened length.
    const half = this.len / 2;
    const tin = this.def.taper.in, inEff = Math.min(tin, half);
    if (inEff < tin) {
      for (let i = 0; i < this.count && this.dist[i] < tin; i++) {
        this.stamps[i * STAMP_STRIDE + 2] *= taperFactor(this.dist[i], inEff) / taperFactor(this.dist[i], tin);
      }
    }
    const out = Math.min(this.def.taper.out, half);
    if (out > 0) {
      for (let i = this.count - 1; i >= 0; i--) {
        const d = this.len - this.dist[i];
        if (d >= out) break;
        this.stamps[i * STAMP_STRIDE + 2] *= taperFactor(d, out);
      }
    }
    this.finished = true;
  }

  clone(): StampEmitter {
    const c = Object.assign(Object.create(StampEmitter.prototype), this) as StampEmitter;
    c.stamps = this.stamps.slice();
    c.bbox = this.bbox.slice();
    c.dist = this.dist.slice();
    c.raw = this.raw.slice();
    c.prev = this.prev?.slice() ?? null;
    c.rng = this.rng.clone();
    return c;
  }

  private params(s: Sample, tiltAng: number) {
    const def = this.def;
    this.lr = (this.diameter / 2) * this.size(s) * (1 + def.tiltWiden * s.tilt);
    this.la = this.alpha(s);
    this.lh = 1 - this.hue(s);
    this.lang = tiltAng;
  }

  private angleAt(dx: number, dy: number): number {
    const a = this.def.angle;
    const base = (a.deg * Math.PI) / 180;
    if (a.mode === "follow") return Math.atan2(dy, dx) + base;
    if (a.mode === "tilt") return this.lang + base;
    return base;
  }

  private segment(x: number, y: number, s: Sample, tiltAng: number) {
    const x0 = this.bx, y0 = this.by, r0 = this.lr, a0 = this.la, h0 = this.lh, t0 = this.lang;
    const dx = x - x0, dy = y - y0;
    const d = Math.hypot(dx, dy);
    this.params(s, tiltAng);
    const r1 = this.lr, a1 = this.la, h1 = this.lh, t1 = this.lang;
    // Ribbon nodes only need to be close enough for the capsule's linear radius to look right.
    const step = () =>
      (this.ribbon ? Math.max(4 * Math.min(r0, r1), MIN_STEP) : Math.max(this.def.spacing * 2 * r0, MIN_STEP)) * this.stepMul;
    // A huge segment (hostile or corrupt points) coarsens the step up front instead of
    // pushing millions of stamps only to decimate them.
    while (d / step() > MAX_STAMPS_PER_STROKE / 2) this.stepMul *= 2;
    let last = -this.carry; // where the previous stamp sits, relative to this segment's start
    for (let pos = last + step(); pos <= d; pos = last + step()) {
      const t = pos / d;
      this.lang = lerpAngle(t0, t1, t);
      this.push(x0 + dx * t, y0 + dy * t, lerp(r0, r1, t), lerp(a0, a1, t), this.angleAt(dx, dy), lerp(h0, h1, t), this.len + pos, dx / d, dy / d);
      last = pos;
    }
    this.lang = t1;
    if (this.ribbon && d - last > 1e-6) {
      // A node on every brush position keeps corners exact.
      this.push(x, y, r1, a1, this.angleAt(dx, dy), h1, this.len + d, dx / d, dy / d);
      last = d;
    }
    this.carry = d - last;
    this.len += d;
    this.bx = x;
    this.by = y;
  }

  private push(x: number, y: number, r: number, a: number, ang: number, hue: number, dist: number, ux = 1, uy = 0) {
    if (this.count >= MAX_STAMPS_PER_STROKE) this.decimate();
    const j = this.def.jitter, g = this.rng;
    const rs = g.next(), ro = g.next(), rh = g.next(), ra = g.next(), rsc = g.next();
    r *= (1 - j.size * rs) * taperFactor(dist, this.def.taper.in);
    a *= 1 - j.opacity * ro;
    hue += (rh * 2 - 1) * j.hue;
    ang += (ra * 2 - 1) * j.angle * Math.PI;
    const off = (rsc * 2 - 1) * this.def.scatter * 2 * r;
    x -= uy * off;
    y += ux * off;
    if ((this.count + 1) * STAMP_STRIDE > this.stamps.length) {
      const grown = new Float32Array(this.stamps.length * 2);
      grown.set(this.stamps);
      this.stamps = grown;
      const gd = new Float32Array(this.dist.length * 2);
      gd.set(this.dist);
      this.dist = gd;
    }
    this.stamps.set([x, y, r, a, ang, hue], this.count * STAMP_STRIDE);
    this.dist[this.count] = dist;
    this.count++;
    // Pad by a hair so float32 rounding of the stored stamp stays inside.
    const pad = r + 1e-3 * (1 + Math.abs(x) + Math.abs(y));
    const b = this.bbox;
    b[0] = Math.min(b[0], x - pad);
    b[1] = Math.min(b[1], y - pad);
    b[2] = Math.max(b[2], x + pad);
    b[3] = Math.max(b[3], y + pad);
  }

  /** Keeps every other stamp and doubles the step, so no stroke passes the cap. */
  private decimate() {
    const n = Math.ceil(this.count / 2);
    for (let i = 0; i < n; i++) {
      this.stamps.copyWithin(i * STAMP_STRIDE, 2 * i * STAMP_STRIDE, (2 * i + 1) * STAMP_STRIDE);
      this.dist[i] = this.dist[2 * i];
    }
    this.count = n;
    this.stepMul *= 2;
  }
}

/** Emits a whole stroke from POINT_STRIDE input points and finishes it. */
export function emitAll(
  def: BrushDef,
  diameter: number,
  pressure: (p: number) => number,
  seed: string,
  points: ArrayLike<number>,
  skip = 0,
): StampEmitter {
  const e = new StampEmitter(def, diameter, pressure, seed, skip);
  for (let i = 0; i + POINT_STRIDE <= points.length; i += POINT_STRIDE) {
    e.add(points[i], points[i + 1], points[i + 2], points[i + 3], points[i + 4], points[i + 5]);
  }
  e.finish();
  return e;
}
