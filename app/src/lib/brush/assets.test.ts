import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { NoteDoc, noteAssets, useBrush } from "../doc/note";
import { MAX_IMAGE_SIDE, addAsset, assetBytes, loadAsset, onAsset, pngSize, putAsset, sha256 } from "./assets";
import { LEGACY } from "./defaults";

/** A PNG signature and IHDR claiming w × h (no pixel data: enough for the header check). */
function pngHeader(w: number, h: number): Uint8Array {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  return b;
}

describe("brush assets", () => {
  it("a note's image must hash to its name, and can't replace one already known", async () => {
    const real = pngHeader(8, 8);
    const sha = await sha256(real);
    await putAsset(sha, pngHeader(9, 9)); // forged bytes under someone else's name
    expect(await loadAsset(sha)).toBeNull();
    await putAsset(sha, real);
    expect(await loadAsset(sha)).toEqual(real);
  });

  it("tells listeners when an image arrives, so a brush drawn without it can redraw", async () => {
    const png = pngHeader(5, 5);
    const sha = await sha256(png);
    const heard: string[] = [];
    const off = onAsset((s) => heard.push(s));
    await putAsset(sha, png);
    off();
    expect(heard).toEqual([sha]);
  });

  it("refuses images that aren't PNGs or claim more than MAX_IMAGE_SIDE pixels a side", async () => {
    expect(pngSize(pngHeader(64, 32))).toEqual([64, 32]);
    expect(pngSize(new TextEncoder().encode("not a png at all, really not"))).toBeNull();
    const bomb = pngHeader(16384, 16384);
    const sha = await sha256(bomb);
    await putAsset(sha, bomb);
    expect(await loadAsset(sha)).toBeNull();
    expect(MAX_IMAGE_SIDE).toBeLessThanOrEqual(4096);
  });

  it("names images by their sha-256 and keeps them in memory", async () => {
    const png = new TextEncoder().encode("abc");
    const sha = await addAsset(png);
    expect(sha).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(assetBytes(sha)).toEqual(png);
    expect(await loadAsset(sha)).toEqual(png);
    expect(await loadAsset("0".repeat(64))).toBeNull();
  });

  it("lists the images a note's brush snapshots use", () => {
    const doc = NoteDoc.create().ydoc;
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    useBrush(doc, LEGACY.pen);
    useBrush(doc, { ...LEGACY.pen, tip: { ...LEGACY.pen.tip, image: a } });
    useBrush(doc, { ...LEGACY.pencil, tip: { ...LEGACY.pencil.tip, image: a }, grain: { ...LEGACY.pencil.grain, image: b } });
    expect(noteAssets(doc).sort()).toEqual([a, b]);
    expect(noteAssets(new Y.Doc())).toEqual([]);
  });
});
