/** A client rectangle (DOMRect-like). */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Page-local highlight quads for a text selection: the range's client rectangles mapped
 * through `toLocal` (screen px -> page-local world units), merged per line. Rectangles whose
 * vertical extents overlap by more than half belong to one line.
 */
export function selectionQuads(rects: Iterable<Box>, toLocal: (x: number, y: number) => [number, number]): number[] {
  const boxes: Box[] = [];
  for (const r of rects) {
    // Map all four corners: under a rotated view a screen box is not a page box.
    const pts = [toLocal(r.left, r.top), toLocal(r.right, r.top), toLocal(r.left, r.bottom), toLocal(r.right, r.bottom)];
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const b = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
    if (b.right - b.left < 0.5 || b.bottom - b.top < 0.5) continue;
    const line = boxes.find((o) => Math.min(o.bottom, b.bottom) - Math.max(o.top, b.top) > 0.5 * Math.min(o.bottom - o.top, b.bottom - b.top));
    if (line) {
      line.left = Math.min(line.left, b.left);
      line.right = Math.max(line.right, b.right);
      line.top = Math.min(line.top, b.top);
      line.bottom = Math.max(line.bottom, b.bottom);
    } else boxes.push(b);
  }
  return boxes.flatMap((b) => [b.left, b.top, b.right, b.top, b.left, b.bottom, b.right, b.bottom]);
}
