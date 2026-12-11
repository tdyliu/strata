import { describe, expect, it } from "vitest";
import { LIGHT, contrast, shades } from "./tokens";

describe("theme tokens", () => {
  const all = [{ id: "light", tokens: LIGHT }, ...shades()];

  it("every shade passes AA", () => {
    for (const { id, tokens: t } of all) {
      expect(contrast(t.graphite, t.paper), `${id} graphite/paper`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.slate, t.paper), `${id} slate/paper`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.slate, t.film, t.paper), `${id} slate/film`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.strata, t.paper), `${id} strata/paper`).toBeGreaterThanOrEqual(3);
      expect(contrast(t["on-strata"], t.strata), `${id} on-strata/strata`).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t.danger, t.paper), `${id} danger/paper`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("has the three dark shades", () => {
    expect(shades().map((s) => s.id)).toEqual(["dim", "dark", "black"]);
  });

  it("black shade is true black", () => {
    expect(shades().find((s) => s.id === "black")!.tokens.paper).toBe("#000000");
  });

  it("light keeps DESIGN.md values", () => {
    expect(LIGHT.paper).toBe("#F6F7F4");
    expect(LIGHT.graphite).toBe("#22282A");
    expect(LIGHT.strata).toBe("#1F6E78");
  });

  it("contrast composites translucent film over the ground", () => {
    expect(contrast("#000000", "rgb(255 255 255 / 0)", "#000000")).toBeCloseTo(1, 5);
    expect(contrast("#000000", "#FFFFFF")).toBeCloseTo(21, 1);
  });
});
