import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { NoteDoc, noteAssets, useBrush } from "../doc/note";
import { addAsset, assetBytes, loadAsset } from "./assets";
import { LEGACY } from "./defaults";

describe("brush assets", () => {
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
