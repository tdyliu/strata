import { describe, expect, it } from "vitest";
import { brushHash, normalize } from "./def";
import { DEFAULT_SET_ID, brushSets, registerBrushSet } from "./defaults";

const set = () => brushSets().find((s) => s.id === DEFAULT_SET_ID)!;

describe("default brush set", () => {
  it("has the 15 brushes the spec lists, in order", () => {
    expect(set().brushes.map((b) => b.def.name)).toEqual([
      "Pencil 2H", "Pencil HB", "Pencil 2B", "Pencil 4B", "Pencil 6B",
      "Fineliner", "Ballpoint", "Fountain", "Marker", "Highlighter",
      "Airbrush", "Watercolour", "Chalk", "Stroke eraser", "Eraser",
    ]);
  });

  it("every def is already normalized, and ids and hashes are unique", () => {
    const b = set().brushes;
    for (const { def } of b) expect(normalize(JSON.parse(JSON.stringify(def)))).toEqual(def);
    expect(new Set(b.map((x) => x.id)).size).toBe(b.length);
    expect(new Set(b.map((x) => brushHash(x.def))).size).toBe(b.length);
    for (const { id } of b) expect(id).toMatch(/^strata\.[a-z0-9-]+$/);
  });

  it("softer pencils are darker and wider", () => {
    const p = set().brushes.slice(0, 5).map((x) => x.def);
    for (let i = 1; i < 5; i++) {
      expect(p[i].flow).toBeGreaterThanOrEqual(p[i - 1].flow);
      expect(p[i].size.default).toBeGreaterThan(p[i - 1].size.default);
    }
  });

  it("the two erasers erase", () => {
    const e = set().brushes.slice(-2).map((x) => x.def.eraser);
    expect(e).toEqual(["stroke", "partial"]);
  });

  it("registering a set with an existing id replaces it", () => {
    const n = brushSets().length;
    registerBrushSet({ id: "test.set", name: "A", brushes: [] });
    registerBrushSet({ id: "test.set", name: "B", brushes: [] });
    expect(brushSets().length).toBe(n + 1);
    expect(brushSets().find((s) => s.id === "test.set")!.name).toBe("B");
  });
});
