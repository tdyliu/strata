import { readPsd } from "ag-psd";
import { describe, expect, it } from "vitest";
import { layerPlan, oraEntries, psdBytes, type LayerPicture } from "./layered";
import { objectsFor } from "./raster";
import { objectsFixture } from "../doc/fixtures";
import { NoteDoc } from "../doc/note";
import { readItem } from "../doc/items";
import "../items/builtins";

const px = (w: number, h: number, v: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4).fill(v) });
const pics: LayerPicture[] = [
  { name: "Page", image: px(4, 3, 255), png: new Uint8Array([1]), opacity: 1, hidden: false },
  { name: "Ink", image: px(4, 3, 10), png: new Uint8Array([2]), opacity: 0.5, hidden: false },
  { name: "Notes & <draft>", image: px(4, 3, 20), png: new Uint8Array([3]), opacity: 1, hidden: true },
];

describe("OpenRaster", () => {
  const entries = oraEntries(pics, 4, 3, new Uint8Array([9]), new Uint8Array([8]));
  const xml = new TextDecoder().decode(entries.find(([n]) => n === "stack.xml")![1]);

  it("ora stack.xml lists layers top first with opacity and visibility", () => {
    expect(xml).toMatch(/<image version="0.0.5" w="4" h="3">/);
    const layers = [...xml.matchAll(/<layer ([^>]*)\/>/g)].map((m) => m[1]);
    expect(layers).toEqual([
      'src="data/2.png" name="Notes &amp; &lt;draft&gt;" opacity="1" visibility="hidden"',
      'src="data/1.png" name="Ink" opacity="0.5" visibility="visible"',
      'src="data/0.png" name="Page" opacity="1" visibility="visible"',
    ]);
    expect(entries.find(([n]) => n === "data/1.png")![1]).toEqual(new Uint8Array([2]));
    expect(entries.map(([n]) => n)).toEqual(expect.arrayContaining(["mergedimage.png", "Thumbnails/thumbnail.png"]));
  });

  it("ora mimetype entry is first and stored", () => {
    const [name, bytes, stored] = entries[0];
    expect([name, new TextDecoder().decode(bytes), stored]).toEqual(["mimetype", "image/openraster", true]);
  });
});

describe("PSD", () => {
  it("psd has a child per layer plus Page", () => {
    const psd = readPsd(psdBytes(pics, 4, 3), { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true });
    expect([psd.width, psd.height]).toEqual([4, 3]);
    expect(psd.children!.map((c) => [c.name, +c.opacity!.toFixed(2), !!c.hidden])).toEqual([
      ["Page", 1, false],
      ["Ink", 0.5, false],
      ["Notes & <draft>", 1, true],
    ]);
  });
});

describe("layerPlan", () => {
  it('layerPictures adds a "Sticky notes" layer when the page has stickies', () => {
    const { doc } = objectsFixture();
    expect(layerPlan(doc, 0).map((p) => p.name)).toEqual(["Page", ...doc.layers(0).map((l) => l.name), "Sticky notes"]);
    expect(layerPlan(NoteDoc.create(), 0).map((p) => p.name)).not.toContain("Sticky notes");
  });

  it("layer pictures list objects with their layer (fixture)", () => {
    const { doc, layers } = objectsFixture();
    const kinds = (opts: Parameters<typeof objectsFor>[2]) => {
      const o = objectsFor(doc, 0, opts);
      return { byLayer: Object.fromEntries([...o.byLayer].map(([l, its]) => [l, its.map((i) => i.kind)])), top: o.top.map((i) => i.kind) };
    };
    const plan = layerPlan(doc, 0);
    expect(kinds(plan[0].opts)).toEqual({ byLayer: {}, top: [] });
    expect(kinds(plan[1].opts)).toEqual({ byLayer: { [layers[0]]: ["image"] }, top: [] });
    expect(kinds(plan[2].opts)).toEqual({ byLayer: { [layers[1]]: ["text"] }, top: [] });
    expect(kinds(plan[3].opts)).toEqual({ byLayer: {}, top: ["sticky"] });
    // A flat picture of the page has everything.
    expect(kinds({})).toEqual({ byLayer: { [layers[0]]: ["image"], [layers[1]]: ["text"] }, top: ["sticky"] });
    expect(doc.items(0).toArray().map(readItem)).toHaveLength(3);
  });

  it("a picture of chosen strokes has no objects", () => {
    const { doc } = objectsFixture();
    expect(objectsFor(doc, 0, { strokes: () => true })).toEqual({ byLayer: new Map(), top: [] });
  });
});
