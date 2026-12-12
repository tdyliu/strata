import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compile, type PressureSpec } from "../ink/pressure";
import fixture from "./__fixtures__/legacy-stamps.json";
import { LEGACY } from "./defaults";
import { STAMP_STRIDE, emitAll, emitterOptions } from "./emitter";

// The fixture pins the emitter itself; curve smoothing is a device setting layered on top.
beforeAll(() => void (emitterOptions.smooth = false));
afterAll(() => void (emitterOptions.smooth = true));

/** v0.3 shader coverage: max over discs of clamp(r - d + 0.5) × alpha. Stamps are [x, y, r, a]. */
function discCov(st: number[], x: number, y: number): number {
  let m = 0;
  for (let i = 0; i < st.length; i += 4) {
    const c = Math.min(1, Math.max(0, st[i + 2] - Math.hypot(x - st[i], y - st[i + 1]) + 0.5)) * st[i + 3];
    if (c > m) m = c;
  }
  return m;
}

/** Ribbon coverage: max over tapered capsules between consecutive nodes. */
function capsuleCov(st: Float32Array, n: number, x: number, y: number): number {
  let m = 0;
  for (let i = 0; i < n; i++) {
    const j = Math.max(0, i - 1);
    const [ax, ay, ar, aa] = st.slice(j * STAMP_STRIDE, j * STAMP_STRIDE + 4);
    const [bx, by, br, ba] = st.slice(i * STAMP_STRIDE, i * STAMP_STRIDE + 4);
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    const t = l2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
    const d = Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
    const c = Math.min(1, Math.max(0, ar + (br - ar) * t - d + 0.5)) * (aa + (ba - aa) * t);
    if (c > m) m = c;
  }
  return m;
}

describe("legacy brushes keep their v0.3 look", () => {
  for (const id of ["pen", "pencil", "marker"] as const) {
    it(id, () => {
      const old = (fixture as unknown as Record<string, number[]>)[id];
      const e = emitAll(LEGACY[id], fixture.size, compile(fixture.pressure as PressureSpec), "x", fixture.points);
      expect(e.ribbon).toBe(true);
      // v0.3 stopped up to one step short of the last point; ribbon mode ends exactly on it.
      const [ex, ey] = [fixture.points[114], fixture.points[115]];
      const END = 6; // last radius + one v0.3 step
      let body = 0, tip = 0;
      for (let x = -8; x <= 84; x += 0.5) {
        for (let y = -20; y <= 20; y += 0.5) {
          const was = discCov(old, x, y), now = capsuleCov(e.stamps, e.count, x, y);
          if (Math.hypot(x - ex, y - ey) < END) tip = Math.max(tip, was - now);
          else body = Math.max(body, Math.abs(was - now));
        }
      }
      expect(body).toBeLessThan(0.07);
      expect(tip).toBeLessThan(0.07); // never shorter than v0.3
    });
  }
});
