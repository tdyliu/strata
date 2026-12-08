import { describe, expect, it } from "vitest";
import { BRUSHES, StampEmitter } from "./brushes";
import { hitStroke, type Stroke } from "./stroke";

function line(x0: number, x1: number, size: number): Stroke {
  const e = new StampEmitter(BRUSHES.marker, size);
  e.add(x0, 0, 1, 0, 0);
  e.add(x1, 0, 1, 0, 0);
  return { id: "s", brush: "marker", color: "#000000", size, pressure: { kind: "exp", k: 0 }, points: [], stamps: e.stamps, count: e.count, bbox: e.bbox };
}

describe("hitStroke", () => {
  const s = line(0, 100, 10); // radius 5
  it("hits on the stroke", () => expect(hitStroke(s, 50, 0, 1)).toBe(true));
  it("hits within radius + eraser radius", () => expect(hitStroke(s, 50, 7.9, 3)).toBe(true));
  it("misses beyond it", () => expect(hitStroke(s, 50, 8.5, 3)).toBe(false));
  it("misses past the end cap", () => expect(hitStroke(s, 110, 0, 3)).toBe(false));
});
