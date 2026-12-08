/** View transform: screen = R(angle) · scale · world + (x, y). Screen units are CSS px. */
export interface View {
  x: number;
  y: number;
  scale: number;
  angle: number;
}

export type Vec = [number, number];

export const IDENTITY: View = { x: 0, y: 0, scale: 1, angle: 0 };
export const MIN_SCALE = 0.1;
export const MAX_SCALE = 32;
const SNAP = (4 * Math.PI) / 180;

const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

export function toScreen(v: View, wx: number, wy: number): Vec {
  const c = Math.cos(v.angle) * v.scale;
  const s = Math.sin(v.angle) * v.scale;
  return [c * wx - s * wy + v.x, s * wx + c * wy + v.y];
}

export function toWorld(v: View, sx: number, sy: number): Vec {
  const c = Math.cos(v.angle) / v.scale;
  const s = Math.sin(v.angle) / v.scale;
  const dx = sx - v.x;
  const dy = sy - v.y;
  return [c * dx + s * dy, -s * dx + c * dy];
}

/** Keep the world point under (sx, sy) fixed after the transform. */
function anchor(v: View, w: Vec, sx: number, sy: number): View {
  const [px, py] = toScreen({ ...v, x: 0, y: 0 }, w[0], w[1]);
  return { ...v, x: sx - px, y: sy - py };
}

export function zoomAt(v: View, sx: number, sy: number, factor: number): View {
  return anchor({ ...v, scale: clampScale(v.scale * factor) }, toWorld(v, sx, sy), sx, sy);
}

export function rotateAt(v: View, sx: number, sy: number, radians: number): View {
  return anchor({ ...v, angle: v.angle + radians }, toWorld(v, sx, sy), sx, sy);
}

export function pan(v: View, dx: number, dy: number): View {
  return { ...v, x: v.x + dx, y: v.y + dy };
}

/** Normalise to (-π, π]. */
export function wrapAngle(a: number): number {
  return a - 2 * Math.PI * Math.ceil((a - Math.PI) / (2 * Math.PI));
}

/**
 * Two-finger gesture: find the view that puts world anchors wa, wb under
 * screen points sa, sb. Rotation within ±4° of a right angle (0, 90, 180, 270) snaps to it.
 */
export function pinch(wa: Vec, wb: Vec, sa: Vec, sb: Vec, snap: boolean): View {
  const wdx = wb[0] - wa[0];
  const wdy = wb[1] - wa[1];
  const sdx = sb[0] - sa[0];
  const sdy = sb[1] - sa[1];
  const wl = Math.hypot(wdx, wdy) || 1;
  const sl = Math.hypot(sdx, sdy) || 1;
  let angle = wrapAngle(Math.atan2(sdy, sdx) - Math.atan2(wdy, wdx));
  if (snap) {
    const right = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(angle - right) < SNAP) angle = wrapAngle(right);
  }
  const scale = clampScale(sl / wl);
  // Anchor the midpoint so clamped scale or snapped angle stay centred between the fingers.
  const wm: Vec = [(wa[0] + wb[0]) / 2, (wa[1] + wb[1]) / 2];
  return anchor({ x: 0, y: 0, scale, angle }, wm, (sa[0] + sb[0]) / 2, (sa[1] + sb[1]) / 2);
}

/** Column-major mat3 mapping world → device px, for WebGL. */
export function viewMatrix(v: View, dpr: number): Float32Array {
  const c = Math.cos(v.angle) * v.scale * dpr;
  const s = Math.sin(v.angle) * v.scale * dpr;
  return new Float32Array([c, s, 0, -s, c, 0, v.x * dpr, v.y * dpr, 1]);
}

/** Axis-aligned screen bounds of a world-space box. */
export function screenBounds(v: View, b: ArrayLike<number>): [number, number, number, number] {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [wx, wy] of [
    [b[0], b[1]],
    [b[2], b[1]],
    [b[0], b[3]],
    [b[2], b[3]],
  ]) {
    const [sx, sy] = toScreen(v, wx, wy);
    x0 = Math.min(x0, sx);
    y0 = Math.min(y0, sy);
    x1 = Math.max(x1, sx);
    y1 = Math.max(y1, sy);
  }
  return [x0, y0, x1, y1];
}
