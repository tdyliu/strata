import { describe, expect, it } from "vitest";
import { NoteDoc } from "../doc/note";
import { readItem, itemCorners, type ImageItem } from "../doc/items";
import { applyCrop, cropFromEdges, uncropped } from "./crop";

const img = (over: Partial<ImageItem> = {}): ImageItem => ({ id: "i", kind: "image", asset: "a", ext: "png", x: 100, y: 100, w: 200, h: 100, rot: 0, opacity: 1, ...over });
const none = { l: 0, t: 0, r: 0, b: 0 };

describe("cropFromEdges", () => {
  it("cropping the left 25% of an unrotated image shifts x by w/8 and crop x by 1/4", () => {
    const c = cropFromEdges(img(), { ...none, l: 50 });
    expect(c.x).toBeCloseTo(125);
    expect(c.w).toBeCloseTo(150);
    expect(c.crop![0]).toBeCloseTo(0.25);
    expect(c.crop![2]).toBeCloseTo(0.75);
  });

  it("crop on a rotated image keeps the opposite edge fixed on the page", () => {
    const it0 = img({ rot: 90 });
    const c = cropFromEdges(it0, { ...none, l: 50 });
    // Right edge corners (local +x side) stay put.
    const before = itemCorners(it0);
    const after = itemCorners({ ...it0, ...c });
    expect(after[1][0]).toBeCloseTo(before[1][0]);
    expect(after[1][1]).toBeCloseTo(before[1][1]);
    expect(after[2][0]).toBeCloseTo(before[2][0]);
    expect(after[2][1]).toBeCloseTo(before[2][1]);
  });

  it("crop clamps at the image edge", () => {
    const c = cropFromEdges(img(), { ...none, l: -40, r: 300 });
    expect(c.crop![0]).toBeCloseTo(0);
    expect(c.w).toBeCloseTo(8);
    expect(c.crop![2]).toBeCloseTo(8 / 200);
  });

  it("an outward drag on a cropped image uncrops up to the image edge", () => {
    const c = cropFromEdges(img({ x: 125, w: 150, crop: [0.25, 0, 0.75, 1] }), { ...none, l: -80 });
    expect(c.crop).toBeUndefined();
    expect(c.w).toBeCloseTo(200);
    expect(c.x).toBeCloseTo(100);
  });
});

describe("uncropped", () => {
  it("restores the whole image in place", () => {
    const u = uncropped(img({ x: 125, w: 150, crop: [0.25, 0, 0.75, 1] }));
    expect(u).toMatchObject({ x: 100, w: 200, h: 100, crop: undefined });
  });
});

describe("applyCrop", () => {
  it("a crop is one undo step", () => {
    const d = NoteDoc.create();
    const id = d.addItem(0, { kind: "image", asset: "a", ext: "png", x: 100, y: 100, w: 200, h: 100, rot: 0, opacity: 1 });
    applyCrop(d, 0, { ...img(), id }, { ...none, l: 50, t: 10 });
    expect((readItem(d.items(0).get(0)) as ImageItem).crop).toBeDefined();
    d.undo.undo();
    expect(readItem(d.items(0).get(0))).toMatchObject({ x: 100, w: 200 });
    expect((readItem(d.items(0).get(0)) as ImageItem).crop).toBeUndefined();
  });
});
