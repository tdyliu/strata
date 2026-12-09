import { readPsd } from "ag-psd";
import { describe, expect, it } from "vitest";
import { oraEntries, psdBytes, type LayerPicture } from "./layered";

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
