/** Tool wheel geometry. Angles are radians, 0 = east, clockwise on screen (y down). */

const TAU = Math.PI * 2;
const mod = (a: number) => ((a % TAU) + TAU) % TAU;

/** Segment i of n is centred at the top plus i steps clockwise. */
export function segmentCentre(i: number, n: number, r: number): [number, number] {
  const a = -Math.PI / 2 + (i * TAU) / n;
  return [Math.cos(a) * r, Math.sin(a) * r];
}

/** Which of n ring segments (inner..outer radius) a point off the centre falls in. */
export function segmentAt(dx: number, dy: number, inner: number, outer: number, n: number): number | null {
  const r = Math.hypot(dx, dy);
  if (r < inner || r > outer) return null;
  const a = mod(Math.atan2(dy, dx) + Math.PI / 2 + Math.PI / n);
  return Math.floor(a / (TAU / n)) % n;
}

/** 0..1 along the arc from `from` to `to` (clockwise when to > from), or null off it. */
export function arcValue(dx: number, dy: number, from: number, to: number): number | null {
  const sweep = to - from;
  const a = Math.atan2(dy, dx);
  const d = sweep >= 0 ? mod(a - from) : mod(from - a);
  const t = d / Math.abs(sweep);
  if (t <= 1 + 1e-9) return Math.min(1, t);
  // Just short of the start wraps to ~TAU: count it as the start.
  return TAU - d < 1e-9 ? 0 : null;
}

/** A hovering pen's side button going down (no contact): the desktop and Android hover trigger. */
export function hoverPress(prevButtons: number, e: { buttons: number; pressure: number; pointerType: string }): boolean {
  return e.pointerType === "pen" && (e.buttons & 1) === 0 && e.pressure === 0 && (e.buttons & 2) !== 0 && (prevButtons & 2) === 0;
}
