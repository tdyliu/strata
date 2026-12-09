import { describe, expect, it } from "vitest";
import { normalize } from "../brush/def";
import { LEGACY } from "../brush/defaults";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke } from "../ink/stroke";
import { strokeOutline } from "./outline";

/** Inside test for the outline: union of its circles (two arcs) and quads, as strokeOutline writes them. */
function inside(d: string, x: number, y: number): boolean {
  for (const sub of d.split("Z").map((s) => s.trim()).filter(Boolean)) {
    const nums = sub.match(/-?[\d.]+(e-?\d+)?/g)!.map(Number);
    if (sub.includes("A")) {
      // M x0 y0 A r r 0 1 0 x1 y1 A r r 0 1 0 x0 y0
      const [x0, y0, r, , , , , x1, y1] = nums;
      const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      if (Math.hypot(x - cx, y - cy) <= r) return true;
    } else {
      const pts: [number, number][] = [];
      for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
      let wind = 0;
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
        if ((ay <= y) !== (by <= y) && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) wind ^= 1;
      }
      if (wind) return true;
    }
  }
  return false;
}

const line = (def = LEGACY.pen, size = 10) =>
  buildStroke({ id: "s", brush: "", def, color: "#000000", size, pressure: DEFAULT_PRESSURE, points: [0, 0, 1, 0, 0, 0, 100, 0, 1, 0, 0, 50] });

describe("strokeOutline", () => {
  it("outline of a two-node stroke is a closed path covering both end circles", () => {
    const flat = normalize({ v: 1, name: "flat", spacing: 5 })!;
    const s = line(flat);
    const d = strokeOutline(s, flat)!;
    expect(d).toMatch(/Z$/);
    expect(inside(d, 0, 0)).toBe(true);
    expect(inside(d, 100, 0)).toBe(true);
    expect(inside(d, 50, 4)).toBe(true);
    expect(inside(d, 50, 8)).toBe(false);
    expect(inside(d, -8, 0)).toBe(false);
    expect(inside(d, 108, 0)).toBe(false);
  });

  it("outline null for pencil", () => {
    // Like the default set's pencils: stamped grain makes it textured. (LEGACY.pencil is a ribbon.)
    const pencil = normalize({ v: 1, name: "Pencil HB", grain: { strength: 0.8, mode: "stamped" } })!;
    expect(strokeOutline(line(pencil), pencil)).toBeNull();
  });

  it("outline respects taper", () => {
    const flat = normalize({ v: 1, name: "flat" })!;
    const tapered = normalize({ v: 1, name: "tapered", taper: { in: 40, out: 0 } })!;
    expect(inside(strokeOutline(line(flat), flat)!, 2, 4)).toBe(true);
    expect(inside(strokeOutline(line(tapered), tapered)!, 2, 4)).toBe(false);
    expect(inside(strokeOutline(line(tapered), tapered)!, 95, 4)).toBe(true);
  });
});
