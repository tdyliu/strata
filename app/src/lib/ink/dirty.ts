import type { Rect } from "../doc/paper";
import type { Stroke } from "./stroke";

/** Smallest rectangle covering both (either may be null). */
export function unionRect(a: Rect | null, b: Rect | null): Rect | null {
  if (!a) return b;
  if (!b) return a;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

const boxRect = (b: ArrayLike<number>, off: readonly [number, number]): Rect => ({ x: b[0] + off[0], y: b[1] + off[1], w: b[2] - b[0], h: b[3] - b[1] });

/** True if a page-local bbox [x0, y0, x1, y1], moved by the page offset, overlaps a world rect. */
export function intersects(r: Rect, b: ArrayLike<number>, off: readonly [number, number]): boolean {
  return b[2] + off[0] >= r.x && b[0] + off[0] <= r.x + r.w && b[3] + off[1] >= r.y && b[1] + off[1] <= r.y + r.h;
}

/**
 * World area an edit touched: the bounds of strokes in only one of the two lists (by identity,
 * so a restyled or moved stroke, which is derived again, counts in both places). Null if none.
 */
export function strokeDiff(old: readonly Stroke[], next: readonly Stroke[], off: readonly [number, number]): Rect | null {
  const was = new Set(old), now = new Set(next);
  let r: Rect | null = null;
  for (const s of old) if (!now.has(s)) r = unionRect(r, boxRect(s.bbox, off));
  for (const s of next) if (!was.has(s)) r = unionRect(r, boxRect(s.bbox, off));
  return r;
}
