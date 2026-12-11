import { describe, expect, it } from "vitest";
import { TILE, isFlippable, textureData, textures } from "./textures";

describe("paper textures", () => {
  it("has the five built-ins", () => {
    expect(textures().map((t) => t.id)).toEqual(["crumpled", "kraft", "recycled", "parchment", "linen"]);
  });

  it("flips only plain None paper", () => {
    expect(isFlippable("#ffffff")).toBe(true);
    expect(isFlippable("#FFFFFF", "linen")).toBe(false);
    expect(isFlippable("#F4EEDC")).toBe(false);
  });

  it("makes the same tile every time", () => {
    expect(textureData("crumpled")).toEqual(textureData("crumpled"));
  });

  it("tiles without a seam", () => {
    for (const t of textures()) {
      const d = textureData(t.id);
      let diff = 0;
      for (let y = 0; y < TILE; y++) {
        const a = (y * TILE) * 4, b = (y * TILE + TILE - 1) * 4;
        for (let c = 0; c < 3; c++) diff += Math.abs(d[a + c] - d[b + c]);
      }
      expect(diff / (TILE * 3), t.id).toBeLessThan(12);
    }
  });

  it("stays near its tint", () => {
    for (const t of textures()) {
      const d = textureData(t.id);
      const n = Number.parseInt(t.tint.slice(1), 16);
      const tint = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
      let sum = [0, 0, 0];
      for (let i = 0; i < d.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += d[i + c];
      sum = sum.map((v) => v / (d.length / 4));
      for (let c = 0; c < 3; c++) expect(Math.abs(sum[c] - tint[c]), `${t.id} channel ${c}`).toBeLessThan(24);
    }
  });
});
