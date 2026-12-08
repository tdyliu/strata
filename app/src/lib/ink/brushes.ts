import { DEFAULT_PRESSURE, compile } from "./pressure";

export type BrushId = "pen" | "pencil" | "marker";

export interface Brush {
  id: BrushId;
  label: string;
  /** Radius at zero pressure, as a fraction of full radius (if pressureSize). */
  minSize: number;
  pressureSize: boolean;
  /** Stamp alpha at zero pressure (if pressureAlpha). */
  minAlpha: number;
  pressureAlpha: boolean;
  /** Extra radius at full tilt, as a fraction of radius. */
  tiltWiden: number;
  /** Stamp step as a fraction of stamp diameter. */
  spacing: number;
  /** Whole-stroke opacity applied when compositing. */
  opacity: number;
  /** Paper-grain strength, 0..1. */
  grain: number;
  blend: "normal" | "multiply";
}

export const BRUSHES: Record<BrushId, Brush> = {
  pen: {
    id: "pen",
    label: "Pen",
    minSize: 0.2,
    pressureSize: true,
    minAlpha: 1,
    pressureAlpha: false,
    tiltWiden: 0,
    spacing: 0.08,
    opacity: 1,
    grain: 0,
    blend: "normal",
  },
  pencil: {
    id: "pencil",
    label: "Pencil",
    minSize: 0.7,
    pressureSize: true,
    minAlpha: 0.2,
    pressureAlpha: true,
    tiltWiden: 0.8,
    spacing: 0.12,
    opacity: 1,
    grain: 0.55,
    blend: "normal",
  },
  marker: {
    id: "marker",
    label: "Marker",
    minSize: 1,
    pressureSize: false,
    minAlpha: 1,
    pressureAlpha: false,
    tiltWiden: 0,
    spacing: 0.08,
    opacity: 0.5,
    grain: 0,
    blend: "multiply",
  },
};

export type Curve = (p: number) => number;
const defaultCurve: Curve = compile(DEFAULT_PRESSURE);

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const MIN_STEP = 0.05;

export function stampParams(
  brush: Brush,
  size: number,
  p: number,
  tiltX: number,
  tiltY: number,
  curve: Curve = defaultCurve,
) {
  const c = curve(p);
  const tilt = Math.min(1, Math.hypot(tiltX, tiltY) / 70);
  const r = (size / 2) * (brush.pressureSize ? lerp(brush.minSize, 1, c) : 1) * (1 + brush.tiltWiden * tilt);
  const a = brush.pressureAlpha ? lerp(brush.minAlpha, 1, c) : 1;
  return { r, a };
}

/** Turns input points into evenly spaced stamps [x, y, r, a] in world units. */
export class StampEmitter {
  stamps = new Float32Array(256);
  count = 0;
  bbox = new Float32Array([Infinity, Infinity, -Infinity, -Infinity]);
  private lx = 0;
  private ly = 0;
  private lr = 0;
  private la = 0;
  private carry = 0;
  private started = false;

  constructor(
    readonly brush: Brush,
    readonly size: number,
    readonly curve: Curve = defaultCurve,
  ) {}

  add(x: number, y: number, p: number, tiltX: number, tiltY: number): void {
    const { r, a } = stampParams(this.brush, this.size, p, tiltX, tiltY, this.curve);
    if (!this.started) {
      this.started = true;
      this.push(x, y, r, a);
    } else {
      const dx = x - this.lx;
      const dy = y - this.ly;
      const d = Math.hypot(dx, dy);
      if (d < 1e-6) return;
      const step = Math.max(this.brush.spacing * 2 * this.lr, MIN_STEP);
      let pos = step - this.carry;
      for (; pos <= d; pos += step) {
        const t = pos / d;
        this.push(this.lx + dx * t, this.ly + dy * t, lerp(this.lr, r, t), lerp(this.la, a, t));
      }
      this.carry = d - (pos - step);
    }
    this.lx = x;
    this.ly = y;
    this.lr = r;
    this.la = a;
  }

  clone(): StampEmitter {
    const c = Object.assign(new StampEmitter(this.brush, this.size, this.curve), this);
    c.stamps = this.stamps.slice();
    c.bbox = this.bbox.slice();
    return c;
  }

  private push(x: number, y: number, r: number, a: number) {
    if ((this.count + 1) * 4 > this.stamps.length) {
      const grown = new Float32Array(this.stamps.length * 2);
      grown.set(this.stamps);
      this.stamps = grown;
    }
    this.stamps.set([x, y, r, a], this.count * 4);
    this.count++;
    // Pad by a hair so float32 rounding of the stored stamp stays inside.
    const pad = r + 1e-3 * (1 + Math.abs(x) + Math.abs(y));
    const b = this.bbox;
    b[0] = Math.min(b[0], x - pad);
    b[1] = Math.min(b[1], y - pad);
    b[2] = Math.max(b[2], x + pad);
    b[3] = Math.max(b[3], y + pad);
  }
}
