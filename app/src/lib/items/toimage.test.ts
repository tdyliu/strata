import { describe, expect, it } from "vitest";
import { NoteDoc } from "../doc/note";
import { readItem, type ImageItem } from "../doc/items";
import { LEGACY } from "../brush/defaults";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke } from "../ink/stroke";
import { RED_PNG } from "../doc/fixtures";
import type { PictureReq } from "../export/pdf";
import { strokesToImage } from "./toimage";

const line = (x0: number, y0: number, x1: number, y1: number, layer?: string) => ({
  ...buildStroke({ id: "x", brush: "", def: LEGACY.pen, color: "#000000", size: 4, pressure: DEFAULT_PRESSURE, points: [x0, y0, 0.5, 0, 0, 0, x1, y1, 0.5, 0, 0, 8] }),
  ...(layer ? { layer } : {}),
});

function setup() {
  const doc = NoteDoc.create();
  const top = doc.addLayer(0);
  const ids = doc.addStrokes(0, [line(100, 100, 200, 150), line(120, 160, 180, 200, top)]);
  const reqs: PictureReq[] = [];
  const deps = { picture: async (r: PictureReq) => (reqs.push(r), { kind: "png" as const, bytes: RED_PNG }) };
  return { doc, files: new Map<string, Uint8Array>(), ids, reqs, deps, top };
}

describe("strokesToImage", () => {
  it("requests transparent png clipped to bounds at 200 dpi", async () => {
    const s = setup();
    await strokesToImage(s.doc, s.files, 0, s.ids, s.deps, 200);
    expect(s.reqs).toHaveLength(1);
    expect(s.reqs[0]).toMatchObject({ page: 0, dpi: 200, background: false, ids: s.ids, kind: "png" });
    expect(s.reqs[0].clip).toEqual([98, 98, 104, 104]);
  });

  it("new item spans the strokes' bounds", async () => {
    const s = setup();
    const id = await strokesToImage(s.doc, s.files, 0, s.ids, s.deps, 200);
    const it = readItem(s.doc.items(0).get(0)) as ImageItem;
    expect(it).toMatchObject({ id, kind: "image", x: 150, y: 150, w: 104, h: 104, rot: 0 });
    expect(s.files.has(`assets/${it.asset}.png`)).toBe(true);
  });

  it("strokes are gone and one undo brings them back", async () => {
    const s = setup();
    await strokesToImage(s.doc, s.files, 0, s.ids, s.deps, 200);
    expect(s.doc.strokes(0).length).toBe(0);
    s.doc.undo.undo();
    expect(s.doc.strokes(0).length).toBe(2);
    expect(s.doc.items(0).length).toBe(0);
  });

  it("item goes on the topmost layer of the selection", async () => {
    const s = setup();
    await strokesToImage(s.doc, s.files, 0, s.ids, s.deps, 200);
    expect(readItem(s.doc.items(0).get(0)).layer).toBe(s.top);
  });
});
