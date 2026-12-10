/** Cropping image objects. The crop is stored as fractions of the image; the item's box is the part shown. */
import type { NoteDoc } from "../doc/note";
import type { ImageItem } from "../doc/items";

/** Page units each edge moves inward (negative: outward, uncropping). */
export interface Edges {
  l: number;
  t: number;
  r: number;
  b: number;
}

/** Smallest side a crop leaves, page units. */
export const MIN_CROP = 8;

type Cropped = Pick<ImageItem, "crop" | "x" | "y" | "w" | "h">;

/** Moves two opposite edges, clamped to the image and to a MIN_CROP side. */
function span(size: number, f0: number, fs: number, a: number, b: number): [number, number] {
  const per = fs / size; // image fraction per page unit
  a = Math.max(a, -f0 / per);
  b = Math.max(b, -(1 - f0 - fs) / per);
  const over = MIN_CROP - (size - a - b);
  if (over > 0) {
    if (b >= a) b -= over;
    else a -= over;
  }
  return [a, b];
}

/** The new crop and box after moving edges; the edges not moved stay fixed on the page, at any rotation. */
export function cropFromEdges(it: ImageItem, e: Edges): Cropped {
  const [fx, fy, fw, fh] = it.crop ?? [0, 0, 1, 1];
  const [l, r] = span(it.w, fx, fw, e.l, e.r);
  const [t, b] = span(it.h, fy, fh, e.t, e.b);
  const sx = fw / it.w, sy = fh / it.h;
  const w = it.w - l - r, h = it.h - t - b;
  const crop: [number, number, number, number] = [fx + l * sx, fy + t * sy, w * sx, h * sy];
  const whole = crop.every((v, i) => Math.abs(v - [0, 0, 1, 1][i]) < 1e-6);
  const a = (it.rot * Math.PI) / 180;
  const dx = (l - r) / 2, dy = (t - b) / 2;
  return { crop: whole ? undefined : crop, w, h, x: it.x + dx * Math.cos(a) - dy * Math.sin(a), y: it.y + dx * Math.sin(a) + dy * Math.cos(a) };
}

/** The whole image again, placed so the shown part doesn't move. */
export function uncropped(it: ImageItem): Cropped {
  const [fx, fy, fw, fh] = it.crop ?? [0, 0, 1, 1];
  return cropFromEdges(it, { l: (-fx * it.w) / fw, t: (-fy * it.h) / fh, r: (-(1 - fx - fw) * it.w) / fw, b: (-(1 - fy - fh) * it.h) / fh });
}

/** Writes a crop into the note: one undo step. */
export function applyCrop(doc: NoteDoc, page: number, it: ImageItem, e: Edges) {
  doc.updateItems(page, [{ id: it.id, patch: cropFromEdges(it, e) }]);
}
