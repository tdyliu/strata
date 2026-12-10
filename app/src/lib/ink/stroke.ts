import type { BrushDef } from "../brush/def";
import { STAMP_STRIDE, emitAll } from "../brush/emitter";
import { compile, type PressureSpec } from "./pressure";
import type { ShapeSpec } from "./shapes";
export type { ShapeSpec };

/** Per input point: x, y (world), pressure, tiltX, tiltY (deg), t (ms since stroke start). */
export const POINT_STRIDE = 6;

export interface Stroke {
  id: string;
  /** Brush key as stored: a snapshot hash, or a v0.3 id ("pen" | "pencil" | "marker"). */
  brush: string;
  /** The brush the key resolves to. Derived, not persisted. */
  def: BrushDef;
  color: string;
  /** Diameter at full pressure, world units. */
  size: number;
  /** Pressure response the stroke was drawn with; points keep raw pressure. */
  pressure: PressureSpec;
  points: number[];
  /** Jitter seed and stamps to skip, kept by pieces a partial erase cuts, so they keep the original's texture. */
  seed?: string;
  skip?: number;
  /** Layer id; missing or unknown means the page's bottom layer. */
  layer?: string;
  /** Stroke opacity 0..1, multiplied with the brush's; missing means 1. */
  opacity?: number;
  /** Parameters of a snapped shape, kept while shapes stay editable. */
  shape?: ShapeSpec;
  /** Derived render data: STAMP_STRIDE floats × count. Capsule nodes when `ribbon`. Not persisted. */
  stamps: Float32Array;
  count: number;
  bbox: Float32Array;
  ribbon: boolean;
  /** Widest stamp radius, world units (level of detail). Derived, not persisted. */
  reach: number;
}

export type StrokeFields = Pick<Stroke, "id" | "brush" | "def" | "color" | "size" | "pressure" | "points" | "seed" | "skip" | "layer" | "opacity" | "shape">;

/** Derives a stroke's stamps from its points. The stroke id seeds jitter, so this is repeatable. */
export function buildStroke(f: StrokeFields): Stroke {
  const e = emitAll(f.def, f.size, compile(f.pressure), f.seed ?? f.id, f.points, f.skip ?? 0);
  return { ...f, stamps: e.stamps, count: e.count, bbox: e.bbox, ribbon: e.ribbon, reach: stampReach(e.stamps, e.count) };
}

/** Widest stamp radius among the first `count` stamps. */
export function stampReach(stamps: Float32Array, count: number): number {
  let r = 0;
  for (let i = 0; i < count; i++) r = Math.max(r, stamps[i * STAMP_STRIDE + 2]);
  return r;
}

/** How far the stroke's ink reaches from its centreline: the widest stamp, plus scatter. */
export function strokeExtent(s: Stroke): number {
  let r = 0;
  for (let i = 0; i < s.count; i++) r = Math.max(r, s.stamps[i * STAMP_STRIDE + 2]);
  return r * (1 + 2 * s.def.scatter);
}

/** True if a disc of radius `rad` at (x, y) touches the stroke (its stamps, or capsules between nodes). */
export function hitStroke(s: Stroke, x: number, y: number, rad: number): boolean {
  const b = s.bbox;
  if (x + rad < b[0] || x - rad > b[2] || y + rad < b[1] || y - rad > b[3]) return false;
  const st = s.stamps;
  const S = STAMP_STRIDE;
  for (let i = 0; i < s.count; i++) {
    const o = i * S;
    let cx = st[o], cy = st[o + 1], r = st[o + 2];
    if (s.ribbon && i > 0) {
      const p = o - S;
      const dx = cx - st[p], dy = cy - st[p + 1];
      const l2 = dx * dx + dy * dy;
      const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - st[p]) * dx + (y - st[p + 1]) * dy) / l2)) : 0;
      cx = st[p] + dx * t;
      cy = st[p + 1] + dy * t;
      r = st[p + 2] + (r - st[p + 2]) * t;
    }
    const reach = r + rad;
    if ((cx - x) ** 2 + (cy - y) ** 2 <= reach * reach) return true;
  }
  return false;
}
