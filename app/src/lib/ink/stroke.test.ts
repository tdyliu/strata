import { describe, expect, it } from "vitest";
import { normalize } from "../brush/def";
import { LEGACY } from "../brush/defaults";
import { buildStroke, hitStroke, strokeExtent } from "./stroke";

const mk = (def = LEGACY.marker) =>
  buildStroke({ id: "s", brush: "marker", def, color: "#000000", size: 10, pressure: { kind: "exp", k: 0 }, points: [0, 0, 1, 0, 0, 0, 100, 0, 1, 0, 0, 8] });

describe("strokeExtent", () => {
  it("covers ink widened by tilt and pushed out by scatter", () => {
    const tilted = [0, 0, 1, 60, 0, 0, 100, 0, 1, 60, 0, 8]; // pen held well over
    const pencil = normalize({ v: 1, tip: { hardness: 0.5 }, tiltWiden: 1, scatter: 1 })!;
    const s = buildStroke({ id: "s", brush: "x", def: pencil, color: "#000000", size: 10, pressure: { kind: "exp", k: 0 }, points: tilted });
    let far = 0;
    for (let i = 0; i < s.count; i++) far = Math.max(far, Math.abs(s.stamps[i * 6 + 1]) + s.stamps[i * 6 + 2]);
    expect(far).toBeGreaterThan(5); // reaches past size / 2
    expect(strokeExtent(s)).toBeGreaterThanOrEqual(far);
  });
});

describe("reach", () => {
  it("is the widest stamp radius", () => {
    const s = mk(normalize({ v: 1, tip: { hardness: 0.5 } })!);
    let r = 0;
    for (let i = 0; i < s.count; i++) r = Math.max(r, s.stamps[i * 6 + 2]);
    expect(r).toBeGreaterThan(0);
    expect(s.reach).toBe(r);
  });
});

for (const [name, s] of [
  ["ribbon (capsules)", mk()],
  ["stamps", mk(normalize({ v: 1, tip: { hardness: 0.5 } })!)],
] as const) {
  describe(`hitStroke, ${name}`, () => {
    it("hits on the stroke", () => expect(hitStroke(s, 50, 0, 1)).toBe(true));
    it("hits within radius + eraser radius", () => expect(hitStroke(s, 50, 7.9, 3)).toBe(true));
    it("misses beyond it", () => expect(hitStroke(s, 50, 8.5, 3)).toBe(false));
    it("misses past the end cap", () => expect(hitStroke(s, 110, 0, 3)).toBe(false));
  });
}

describe("buildStroke", () => {
  it("derives stamps with the stroke id as seed", () => {
    const s = mk();
    expect(s.ribbon).toBe(true);
    expect(s.count).toBeGreaterThan(1);
    expect(s.bbox[2]).toBeGreaterThanOrEqual(105);
  });
});
