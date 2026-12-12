import { toScreen, type View } from "./camera";
import { POINT_STRIDE } from "./stroke";

/** 3×3 affine, column-major (as WebGL wants it): x' = m0 x + m3 y + m6, y' = m1 x + m4 y + m7. */
export type Affine = Float32Array;

export const IDENT: Affine = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

/** a ∘ b: apply b, then a. */
export function compose(a: Affine, b: Affine): Affine {
  const o = new Float32Array(9);
  for (let c = 0; c < 3; c++)
    for (let r = 0; r < 3; r++) o[c * 3 + r] = a[r] * b[c * 3] + a[3 + r] * b[c * 3 + 1] + a[6 + r] * b[c * 3 + 2];
  return o;
}

export const translate = (dx: number, dy: number): Affine => new Float32Array([1, 0, 0, 0, 1, 0, dx, dy, 1]);

export function scaleAbout(cx: number, cy: number, sx: number, sy: number): Affine {
  return new Float32Array([sx, 0, 0, 0, sy, 0, cx - sx * cx, cy - sy * cy, 1]);
}

export function rotateAbout(cx: number, cy: number, rad: number): Affine {
  const c = Math.cos(rad), s = Math.sin(rad);
  return new Float32Array([c, s, 0, -s, c, 0, cx - c * cx + s * cy, cy - s * cx - c * cy, 1]);
}

export function apply(m: Affine, x: number, y: number): [number, number] {
  return [m[0] * x + m[3] * y + m[6], m[1] * x + m[4] * y + m[7]];
}

/** Stroke points with x, y mapped; pressure, tilt and time kept. */
export function applyPoints(m: Affine, points: number[]): number[] {
  const out = points.slice();
  for (let i = 0; i + 1 < out.length; i += POINT_STRIDE) [out[i], out[i + 1]] = apply(m, points[i], points[i + 1]);
  return out;
}

/** How much the map scales lengths (√|det|): what stroke sizes are multiplied by. */
export function uniformScale(m: Affine): number {
  return Math.sqrt(Math.abs(m[0] * m[4] - m[1] * m[3]));
}

/** Even-odd test; `poly` is flat [x0, y0, x1, y1, ...]. */
export function pointInPolygon(poly: ArrayLike<number>, x: number, y: number): boolean {
  let inside = false;
  const n = poly.length >> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[2 * i], yi = poly[2 * i + 1], xj = poly[2 * j], yj = poly[2 * j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Strokes the lasso takes: at least half their points inside, or any point for strokes under 4 points. */
export function lassoPick(poly: number[], strokes: { id: string; points: number[] }[]): string[] {
  const out: string[] = [];
  for (const s of strokes) {
    const n = Math.floor(s.points.length / POINT_STRIDE);
    let k = 0;
    for (let i = 0; i < n; i++) if (pointInPolygon(poly, s.points[i * POINT_STRIDE], s.points[i * POINT_STRIDE + 1])) k++;
    if (n < 4 ? k > 0 : k * 2 >= n) out.push(s.id);
  }
  return out;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export function selectionBox(strokes: { bbox: ArrayLike<number> }[]): Box {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const s of strokes) {
    b.x0 = Math.min(b.x0, s.bbox[0]);
    b.y0 = Math.min(b.y0, s.bbox[1]);
    b.x1 = Math.max(b.x1, s.bbox[2]);
    b.y1 = Math.max(b.y1, s.bbox[3]);
  }
  return b;
}

export type Handle = "move" | "nw" | "ne" | "se" | "sw" | "rotate";
export const CORNERS = ["nw", "ne", "se", "sw"] as const;
/** Screen px from the top edge to the rotate handle. */
export const ROTATE_GAP = 32;
const REACH = 22; // half a 44 px target

/** Screen positions of the box's corners (nw, ne, se, sw) and its rotate handle, under `m` then the page origin `off`. */
export function handlePoints(box: Box, m: Affine, view: View, off: readonly [number, number] = [0, 0]): { corners: [number, number][]; rotate: [number, number] } {
  const scr = (x: number, y: number) => {
    const [wx, wy] = apply(m, x, y);
    return toScreen(view, wx + off[0], wy + off[1]);
  };
  const corners = [scr(box.x0, box.y0), scr(box.x1, box.y0), scr(box.x1, box.y1), scr(box.x0, box.y1)];
  const top = scr((box.x0 + box.x1) / 2, box.y0);
  const below = scr((box.x0 + box.x1) / 2, box.y1);
  const len = Math.hypot(top[0] - below[0], top[1] - below[1]) || 1;
  const up: [number, number] = [(top[0] - below[0]) / len, (top[1] - below[1]) / len];
  return { corners, rotate: [top[0] + up[0] * ROTATE_GAP, top[1] + up[1] * ROTATE_GAP] };
}

/** What a press at screen (sx, sy) grabs: a corner, the rotate handle, the inside (move), or nothing. */
export function handleAt(box: Box, m: Affine, view: View, sx: number, sy: number, off: readonly [number, number] = [0, 0]): Handle | null {
  const { corners, rotate } = handlePoints(box, m, view, off);
  if (Math.hypot(rotate[0] - sx, rotate[1] - sy) <= REACH) return "rotate";
  for (let i = 0; i < 4; i++) if (Math.hypot(corners[i][0] - sx, corners[i][1] - sy) <= REACH) return CORNERS[i];
  return pointInPolygon(corners.flat(), sx, sy) ? "move" : null;
}

export function invert(m: Affine): Affine {
  const det = m[0] * m[4] - m[1] * m[3] || 1e-12;
  const a = m[4] / det, b = -m[1] / det, c = -m[3] / det, d = m[0] / det;
  return new Float32Array([a, b, 0, c, d, 0, -(a * m[6] + c * m[7]), -(b * m[6] + d * m[7]), 1]);
}

interface Placed {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
}

export const cornersOf = (it: Omit<Placed, "id">): [number, number][] => {
  const a = (it.rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), hw = it.w / 2, hh = it.h / 2;
  return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([dx, dy]) => [it.x + dx * c - dy * s, it.y + dx * s + dy * c]);
};

/** Objects the lasso takes: centre or any corner inside. */
export function lassoPickItems(poly: number[], items: Placed[]): string[] {
  return items.filter((it) => [[it.x, it.y], ...cornersOf(it)].some(([x, y]) => pointInPolygon(poly, x, y))).map((it) => it.id);
}

/** An object's place after the map: centre moved, turned by the map's rotation, sized by its uniform scale. */
export function applyToItem(m: Affine, it: Omit<Placed, "id">): Omit<Placed, "id"> {
  const [x, y] = apply(m, it.x, it.y);
  const k = uniformScale(m);
  const turn = (Math.atan2(m[1], m[0]) * 180) / Math.PI;
  return { x, y, w: it.w * k, h: it.h * k, rot: (((it.rot + turn) % 360) + 360) % 360 };
}

/** Bounds of objects' corners, merged into a box (or a fresh box when `into` is empty). */
export function itemsBox(items: Omit<Placed, "id">[], into: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }): Box {
  const b = { ...into };
  for (const it of items)
    for (const [x, y] of cornersOf(it)) {
      b.x0 = Math.min(b.x0, x);
      b.y0 = Math.min(b.y0, y);
      b.x1 = Math.max(b.x1, x);
      b.y1 = Math.max(b.y1, y);
    }
  return b;
}
