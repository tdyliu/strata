/** Lasso to image: selected strokes become one picture object, in their place. */
import type { NoteDoc } from "../doc/note";
import { readPoints } from "../doc/note";
import { layerOf } from "../doc/layers";
import { sha256 } from "../brush/assets";
import { POINT_STRIDE } from "../ink/stroke";
import type { PdfDeps } from "../export/pdf";

/** Picture resolution: Standard 200 dpi, High 300. */
export type ToImageDpi = 200 | 300;

/** Turns strokes into a transparent PNG object at their bounds, on the topmost layer among them; one undo step. */
export async function strokesToImage(doc: NoteDoc, files: Map<string, Uint8Array>, page: number, ids: string[], deps: PdfDeps, dpi: ToImageDpi): Promise<string> {
  const want = new Set(ids);
  const layers = doc.layers(page);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, top = -1;
  for (const m of doc.strokes(page)) {
    if (!want.has(String(m.get("id")))) continue;
    const r = Number(m.get("size")) / 2;
    const p = readPoints(m);
    for (let i = 0; i + 1 < p.length; i += POINT_STRIDE) {
      x0 = Math.min(x0, p[i] - r);
      y0 = Math.min(y0, p[i + 1] - r);
      x1 = Math.max(x1, p[i] + r);
      y1 = Math.max(y1, p[i + 1] + r);
    }
    top = Math.max(top, layers.findIndex((l) => l.id === layerOf(m.get("layer"), layers)));
  }
  if (!isFinite(x0)) throw new Error("no strokes to convert");
  const clip: [number, number, number, number] = [x0, y0, x1 - x0, y1 - y0];
  const pic = await deps.picture({ doc, files, page, dpi, background: false, ids, clip, kind: "png" });
  const sha = await sha256(pic.bytes);
  files.set(`assets/${sha}.png`, pic.bytes);
  let id = "";
  doc.group(() => {
    id = doc.addItem(page, { kind: "image", asset: sha, ext: "png", x: x0 + clip[2] / 2, y: y0 + clip[3] / 2, w: clip[2], h: clip[3], rot: 0, opacity: 1, layer: layers[Math.max(0, top)].id });
    doc.deleteStrokes(page, ids);
  });
  return id;
}
