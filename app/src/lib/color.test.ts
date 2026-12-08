import { beforeEach, describe, expect, it } from "vitest";
import { ColorStore, hexToRgb, hslToRgb, palettes, parseHex, registerPalette, rgbToHex, rgbToHsl } from "./color.svelte";

const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
});
beforeEach(() => store.clear());

describe("conversions", () => {
  it("hex and rgb round-trip", () => {
    expect(hexToRgb("#1F6E78")).toEqual([31, 110, 120]);
    expect(rgbToHex([31, 110, 120])).toBe("#1F6E78");
    expect(rgbToHex([300, -4, 15.6])).toBe("#FF0010");
  });
  it("hsl round-trips within 1/255", () => {
    for (const hex of ["#22282A", "#2450A8", "#C8412E", "#4F7A2E", "#C99A2E", "#F2D33A", "#FFFFFF", "#000000", "#808080"]) {
      const rgb = hexToRgb(hex)!;
      const back = hslToRgb(rgbToHsl(rgb));
      back.forEach((v, i) => expect(Math.abs(v - rgb[i])).toBeLessThanOrEqual(1));
    }
    expect(rgbToHsl([255, 0, 0])).toEqual([0, 100, 50]);
  });
  it("parseHex accepts short, bare and long forms only", () => {
    expect(parseHex("#abc")).toBe("#AABBCC");
    expect(parseHex("abc")).toBe("#AABBCC");
    expect(parseHex(" #1f6e78 ")).toBe("#1F6E78");
    for (const bad of ["", "#ab", "abcd", "#ggg", "#12345", "1234567", "red"]) expect(parseHex(bad)).toBeNull();
  });
});

describe("palettes and recents", () => {
  it("has the built-in Ink palette and takes plugins", () => {
    expect(palettes().find((p) => p.id === "ink")?.colors).toContain("#2450A8");
    registerPalette({ id: "test", name: "Test", colors: ["#123456"] });
    expect(palettes().some((p) => p.id === "test")).toBe(true);
  });
  it("keeps 12 recents, newest first, deduped, persisted", () => {
    const c = new ColorStore();
    for (let i = 0; i < 14; i++) c.pushRecent(rgbToHex([i, 0, 0]));
    c.pushRecent("#050000");
    expect(c.recents.length).toBe(12);
    expect(c.recents[0]).toBe("#050000");
    expect(c.recents.filter((x) => x === "#050000").length).toBe(1);
    expect(new ColorStore().recents).toEqual(c.recents);
  });
  it("edits user palettes", () => {
    const c = new ColorStore();
    const id = c.addPalette("Sketch");
    c.addColor(id, "#112233");
    c.addColor(id, "#112233");
    c.renamePalette(id, "Notes");
    expect(c.user).toEqual([{ id, name: "Notes", colors: ["#112233"] }]);
    c.removeColor(id, "#112233");
    expect(new ColorStore().user[0].colors).toEqual([]);
  });
});
