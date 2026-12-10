import { describe, expect, it } from "vitest";
import { NoteDoc } from "../doc/note";
import { readItem } from "../doc/items";
import { RED_PNG } from "../doc/fixtures";
import { exifOrientation, imageSize, intakeImage, placeImage, referencedAssets } from "./intake";

/** A JPEG header: SOI, an APP1 Exif block with one Orientation entry (big-endian), and SOF0 with the size. */
function jpeg(w: number, h: number, orientation?: number): Uint8Array {
  const out: number[] = [0xff, 0xd8];
  if (orientation) {
    const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
    const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    out.push(0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body);
  }
  out.push(0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  out.push(0xff, 0xd9);
  return Uint8Array.from(out);
}

const noEncode = { encode: async () => { throw new Error("should not re-encode"); } };

describe("image intake", () => {
  it("exifOrientation reads 6 from a JPEG header", () => {
    expect(exifOrientation(jpeg(10, 10, 6))).toBe(6);
    expect(exifOrientation(jpeg(10, 10))).toBe(1);
  });

  it("imageSize reads PNG and JPEG headers, turned by the orientation", () => {
    expect(imageSize(RED_PNG)).toEqual([1, 1]);
    expect(imageSize(jpeg(600, 400))).toEqual([600, 400]);
    expect(imageSize(jpeg(600, 400, 6))).toEqual([400, 600]);
  });

  it("intakeImage keeps small PNG bytes unchanged", async () => {
    const r = await intakeImage(RED_PNG, "image/png", 2048, noEncode);
    expect(r).toEqual({ bytes: RED_PNG, ext: "png", w: 1, h: 1 });
  });

  it("intakeImage scales a 6000×4000 image to 2048 longest side", async () => {
    const asked: unknown[] = [];
    const encode = async (_b: Uint8Array, w: number, h: number, ext: "png" | "jpg") => (asked.push([w, h, ext]), new Uint8Array([1]));
    const r = await intakeImage(jpeg(6000, 4000), "image/jpeg", 2048, { encode });
    expect(asked).toEqual([[2048, 1365, "jpg"]]);
    expect(r).toMatchObject({ ext: "jpg", w: 2048, h: 1365 });
  });

  it("intakeImage re-encodes an EXIF-turned JPEG upright", async () => {
    const asked: unknown[] = [];
    const encode = async (_b: Uint8Array, w: number, h: number, ext: "png" | "jpg") => (asked.push([w, h, ext]), new Uint8Array([1]));
    await intakeImage(jpeg(300, 200, 6), "image/jpeg", 2048, { encode });
    expect(asked).toEqual([[200, 300, "jpg"]]);
  });

  it("placeImage fits within 60% of a 612×792 page", async () => {
    const d = NoteDoc.create();
    d.setPageBg([0], { kind: "image", asset: "b".repeat(64) }, [612, 792]);
    d.setPageBg([0], null);
    const files = new Map<string, Uint8Array>();
    await placeImage(d, files, 0, { bytes: RED_PNG, ext: "png", w: 2000, h: 1000 }, { page: [612, 792] });
    const it = readItem(d.items(0).get(0));
    expect(it).toMatchObject({ kind: "image", x: 306, y: 396 });
    expect(it.w).toBeCloseTo(612 * 0.6);
    expect(it.h).toBeCloseTo(612 * 0.3);
    expect([...files.keys()]).toEqual([`assets/${(it as { asset: string }).asset}.png`]);
  });

  it("placeImage centres on a drop point and never upscales past natural size", async () => {
    const d = NoteDoc.create();
    await placeImage(d, new Map(), 0, { bytes: RED_PNG, ext: "png", w: 40, h: 20 }, { page: [612, 792], at: [100, 50] });
    expect(readItem(d.items(0).get(0))).toMatchObject({ x: 100, y: 50, w: 40, h: 20 });
  });

  it("referencedAssets includes item and bg assets and not a deleted image's", async () => {
    const d = NoteDoc.create();
    const files = new Map<string, Uint8Array>();
    await placeImage(d, files, 0, { bytes: RED_PNG, ext: "png", w: 4, h: 4 }, { page: [612, 792] });
    const id = await placeImage(d, files, 0, { bytes: Uint8Array.from([1, 2, 3]), ext: "jpg", w: 4, h: 4 }, { page: [612, 792] });
    d.setPageBg([0], { kind: "pdf", asset: "c".repeat(64), index: 0 });
    d.deleteItems(0, [id]);
    const refs = referencedAssets(d);
    expect(refs.has(`assets/${"c".repeat(64)}.pdf`)).toBe(true);
    expect([...refs].filter((n) => n.endsWith(".png")).length).toBe(1);
    expect([...refs].some((n) => n.endsWith(".jpg"))).toBe(false);
  });
});
