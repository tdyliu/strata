import type { Rect } from "../doc/paper";

/** Long side of the overview picture, device pixels. */
export const OVERVIEW_MAX = 1024;

/**
 * World area the overview covers: the content, clipped to 5 x 5 view sizes centred on the view
 * (so a long note or a huge canvas still gets a useful picture). Null when nothing is there.
 */
export function overviewBounds(content: Rect | null, view: Rect): Rect | null {
  if (!content) return null;
  const x0 = Math.max(content.x, view.x - 2 * view.w);
  const y0 = Math.max(content.y, view.y - 2 * view.h);
  const x1 = Math.min(content.x + content.w, view.x + 3 * view.w);
  const y1 = Math.min(content.y + content.h, view.y + 3 * view.h);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** Pixel size of the overview for `b`: long side `max`, aspect kept, no side under 1. */
export function overviewSize(b: Rect, max = OVERVIEW_MAX): [number, number] {
  const k = max / Math.max(b.w, b.h);
  return [Math.max(1, Math.round(b.w * k)), Math.max(1, Math.round(b.h * k))];
}
