/** Turns a page's objects into quads for the renderer: per layer (under its ink), and stickies on top. */
import { itemCorners, type ImageItem, type Item } from "../doc/items";
import { layerOf, type Layer } from "../doc/layers";
import type { Rect } from "../doc/paper";
import type { ObjectDraw } from "./backend";
import { kindOf, shownSize } from "./kinds";

export interface DrawDeps {
  /** Texture key of a painted object, or null while it paints. */
  texture(it: Item): string | null;
  /** An image object's bitmap, or null while it decodes. */
  bitmap(it: ImageItem): ImageBitmap | null;
}

/** The crop as uv fractions (crop is stored as fractions of the image: [x, y, w, h]). */
export function cropUv(crop?: [number, number, number, number]): [number, number, number, number] {
  if (!crop) return [0, 0, 1, 1];
  const [x, y, w, h] = crop;
  return [x, y, x + w, y + h];
}

export function objectDraws(
  items: Item[],
  layers: Layer[],
  off: readonly [number, number],
  clip: Rect,
  deps: DrawDeps,
  excluded: ReadonlySet<string> = new Set(),
): { byLayer: Map<string, ObjectDraw[]>; top: ObjectDraw[] } {
  const byLayer = new Map<string, ObjectDraw[]>();
  const top: ObjectDraw[] = [];
  for (const it of items) {
    if (excluded.has(it.id)) continue;
    let src: string | ImageBitmap | null;
    let uv: [number, number, number, number] = [0, 0, 1, 1];
    if (it.kind === "image") {
      src = deps.bitmap(it as ImageItem);
      uv = cropUv((it as ImageItem).crop);
    } else src = deps.texture(it);
    if (!src) continue;
    const [w, h] = shownSize(it);
    const corners = itemCorners({ x: it.x, y: it.y, w, h, rot: it.rot }).flatMap(([x, y]) => [x + off[0], y + off[1]]);
    const d: ObjectDraw = { src, corners, uv, clip, opacity: it.opacity };
    if (!kindOf(it).onLayer) top.push(d);
    else {
      const l = layerOf(it.layer, layers);
      const list = byLayer.get(l);
      if (list) list.push(d);
      else byLayer.set(l, [d]);
    }
  }
  return { byLayer, top };
}
