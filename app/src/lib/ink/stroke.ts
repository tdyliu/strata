import type { BrushId } from "./brushes";
import type { PressureSpec } from "./pressure";

/** Per input point: x, y (world), pressure, tiltX, tiltY (deg), t (ms since stroke start). */
export const POINT_STRIDE = 6;

export interface Stroke {
  id: string;
  brush: BrushId;
  color: string;
  /** Diameter at full pressure, world units. */
  size: number;
  /** Pressure response the stroke was drawn with; points keep raw pressure. */
  pressure: PressureSpec;
  points: number[];
  /** Derived render data: [x, y, r, a] × count. Not persisted. */
  stamps: Float32Array;
  count: number;
  bbox: Float32Array;
}

/** True if a disc of radius `rad` at (x, y) touches any stamp of the stroke. */
export function hitStroke(s: Stroke, x: number, y: number, rad: number): boolean {
  const b = s.bbox;
  if (x + rad < b[0] || x - rad > b[2] || y + rad < b[1] || y - rad > b[3]) return false;
  const st = s.stamps;
  for (let i = 0; i < s.count * 4; i += 4) {
    const reach = st[i + 2] + rad;
    const dx = st[i] - x;
    const dy = st[i + 1] - y;
    if (dx * dx + dy * dy <= reach * reach) return true;
  }
  return false;
}
