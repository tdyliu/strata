import * as Y from "yjs";

/** A page's layer: metadata only. Strokes name their layer by id (`layer` key). */
export interface Layer {
  id: string;
  name: string;
  hidden: boolean;
  locked: boolean;
  opacity: number;
}

/** The implicit layer of a page that has never had its layers edited. */
export const BASE_LAYER: Layer = { id: "base", name: "Layer 1", hidden: false, locked: false, opacity: 1 };

/** Bottom to top. A page without `layers` has the one implicit base layer. */
export function readLayers(page: Y.Map<unknown>): Layer[] {
  const arr = page.get("layers");
  if (!(arr instanceof Y.Array)) return [BASE_LAYER];
  const out: Layer[] = [];
  for (const m of arr.toArray()) {
    if (!(m instanceof Y.Map)) continue;
    const id = m.get("id");
    if (typeof id !== "string" || !id) continue;
    const name = m.get("name");
    const op = Number(m.get("opacity") ?? 1);
    out.push({
      id,
      name: typeof name === "string" && name ? name : `Layer ${out.length + 1}`,
      hidden: m.get("hidden") === true,
      locked: m.get("locked") === true,
      opacity: Number.isFinite(op) ? Math.min(1, Math.max(0, op)) : 1,
    });
  }
  return out.length ? out : [BASE_LAYER];
}

/** The layer a stroke belongs to: its own if the page has it, else the bottom layer. */
export function layerOf(strokeLayer: unknown, layers: Layer[]): string {
  return typeof strokeLayer === "string" && layers.some((l) => l.id === strokeLayer) ? strokeLayer : layers[0].id;
}

export function layerMap(l: Layer): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(l)) m.set(k, v);
  return m;
}
