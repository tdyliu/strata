import type { BrushDef } from "../brush/def";
import { isRibbon, STAMP_STRIDE } from "../brush/emitter";
import type { Stroke } from "../ink/stroke";

const f = (v: number) => +v.toFixed(2);

/**
 * A ribbon stroke as one SVG path (page-local units), to fill with the nonzero rule: a circle
 * per capsule node and the quad joining each pair's outer tangents, all wound the same way so
 * overlaps don't cancel. Null for textured brushes: those export as pictures.
 */
export function strokeOutline(s: Stroke, def: BrushDef): string | null {
  if (!isRibbon(def) || !s.stamps || !s.count) return null;
  const st = s.stamps;
  const parts: string[] = [];
  for (let i = 0; i < s.count; i++) {
    const x = st[i * STAMP_STRIDE], y = st[i * STAMP_STRIDE + 1], r = st[i * STAMP_STRIDE + 2];
    if (!(r > 0)) continue;
    // Two arcs, sweep 0: right -> top -> left -> bottom (negative area with y down).
    parts.push(`M${f(x + r)} ${f(y)}A${f(r)} ${f(r)} 0 1 0 ${f(x - r)} ${f(y)}A${f(r)} ${f(r)} 0 1 0 ${f(x + r)} ${f(y)}Z`);
    if (i === 0) continue;
    const px = st[(i - 1) * STAMP_STRIDE], py = st[(i - 1) * STAMP_STRIDE + 1], pr = st[(i - 1) * STAMP_STRIDE + 2];
    const dx = x - px, dy = y - py;
    const d = Math.hypot(dx, dy);
    const k = (pr - r) / d;
    if (!(d > 0) || Math.abs(k) >= 1) continue; // one circle holds the other
    const ux = dx / d, uy = dy / d;
    const c = Math.sqrt(1 - k * k);
    // Unit normals of the two outer tangents: k·u ± c·n, n = u turned a quarter.
    const ax = k * ux - c * uy, ay = k * uy + c * ux;
    const bx = k * ux + c * uy, by = k * uy - c * ux;
    let q: [number, number][] = [
      [px + pr * ax, py + pr * ay],
      [x + r * ax, y + r * ay],
      [x + r * bx, y + r * by],
      [px + pr * bx, py + pr * by],
    ];
    let area = 0;
    for (let j = 0; j < 4; j++) area += q[j][0] * q[(j + 1) % 4][1] - q[(j + 1) % 4][0] * q[j][1];
    if (area > 0) q = q.reverse();
    parts.push(`M${q.map(([a, b]) => `${f(a)} ${f(b)}`).join("L")}Z`);
  }
  return parts.length ? parts.join("") : null;
}
