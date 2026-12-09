/** Which of a page's objects an export shows, by layer. Kept apart from raster.ts so the PDF worker stays free of WebGL. */
import { layerOf } from "../doc/layers";
import type { NoteDoc } from "../doc/note";
import { readItem, type Item } from "../doc/items";
import { kindOf } from "../items/kinds";
import "../items/builtins";

/** The page's objects a picture shows: on its layers (under their ink) and stickies on top. None when strokes are picked. */
export function objectsFor(doc: NoteDoc, page: number, opts: { layers?: string[]; strokes?: unknown; stickies?: boolean }): { byLayer: Map<string, Item[]>; top: Item[] } {
  const byLayer = new Map<string, Item[]>();
  const top: Item[] = [];
  if (opts.strokes) return { byLayer, top };
  const layers = doc.layers(page);
  const want = new Set(opts.layers ?? layers.filter((l) => !l.hidden).map((l) => l.id));
  const stickies = opts.stickies ?? opts.layers === undefined;
  for (const it of doc.items(page).toArray().map(readItem)) {
    if (!kindOf(it).onLayer) {
      if (stickies) top.push(it);
      continue;
    }
    const l = layerOf(it.layer, layers);
    if (!want.has(l)) continue;
    const list = byLayer.get(l);
    if (list) list.push(it);
    else byLayer.set(l, [it]);
  }
  return { byLayer, top };
}

