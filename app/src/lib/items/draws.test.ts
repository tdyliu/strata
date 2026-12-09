import { describe, expect, it } from "vitest";
import { objectDraws } from "./draws";
import type { Item } from "../doc/items";
import type { Layer } from "../doc/layers";
import "./builtins";

const layers: Layer[] = [
  { id: "l1", name: "Layer 1", hidden: false, locked: false, opacity: 1 },
  { id: "l2", name: "Layer 2", hidden: false, locked: false, opacity: 1 },
];
const style = { font: "sans", size: 16, color: "#000000", align: "left", bold: false, italic: false } as const;
const clip = { x: 0, y: 0, w: 1000, h: 1000 };
const bmp = { width: 100, height: 50 } as unknown as ImageBitmap;
const deps = { texture: (it: Item) => `tex:${it.id}`, bitmap: () => bmp };

describe("objectDraws", () => {
  it("offsets corners by the page origin and sorts by layer", () => {
    const items: Item[] = [
      { id: "t", kind: "text", layer: "l2", x: 10, y: 20, w: 20, h: 10, rot: 0, opacity: 0.5, text: "a", style },
      { id: "u", kind: "text", x: 0, y: 0, w: 2, h: 2, rot: 0, opacity: 1, text: "b", style },
    ];
    const d = objectDraws(items, layers, [100, 200], clip, deps);
    expect(d.byLayer.get("l2")![0]).toMatchObject({ src: "tex:t", corners: [100, 215, 120, 215, 120, 225, 100, 225], opacity: 0.5, uv: [0, 0, 1, 1] });
    expect(d.byLayer.get("l1")![0].src).toBe("tex:u");
    expect(d.top).toEqual([]);
  });

  it("puts stickies on top at their shown size", () => {
    const items: Item[] = [{ id: "s", kind: "sticky", x: 50, y: 50, w: 200, h: 200, rot: 0, opacity: 1, text: "", color: "#FFE58A", open: false, style }];
    const d = objectDraws(items, layers, [0, 0], clip, deps);
    expect(d.top[0].corners).toEqual([36, 36, 64, 36, 64, 64, 36, 64]);
    expect(d.byLayer.size).toBe(0);
  });

  it("draws images from their bitmap with the crop as uv", () => {
    const items: Item[] = [{ id: "i", kind: "image", x: 0, y: 0, w: 10, h: 10, rot: 0, opacity: 1, asset: "a", ext: "png", crop: [0.25, 0, 0.5, 1] }];
    const d = objectDraws(items, layers, [0, 0], clip, deps);
    expect(d.byLayer.get("l1")![0]).toMatchObject({ src: bmp, uv: [0.25, 0, 0.75, 1] });
  });

  it("skips excluded ids and objects whose texture isn't ready", () => {
    const items: Item[] = [
      { id: "x", kind: "text", x: 0, y: 0, w: 2, h: 2, rot: 0, opacity: 1, text: "", style },
      { id: "y", kind: "text", x: 0, y: 0, w: 2, h: 2, rot: 0, opacity: 1, text: "", style },
    ];
    const d = objectDraws(items, layers, [0, 0], clip, { ...deps, texture: (it) => (it.id === "y" ? null : "k") }, new Set(["x"]));
    expect(d.byLayer.size).toBe(0);
  });
});
