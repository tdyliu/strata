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

/** Strokes in draw order: layer by layer from the bottom, then array order. Hidden layers are dropped. */
export function drawOrder<T extends { layer?: string }>(strokes: T[], layers: Layer[]): T[] {
  const buckets = new Map<string, T[]>(layers.map((l) => [l.id, []]));
  for (const s of strokes) buckets.get(layerOf(s.layer, layers))!.push(s);
  return layers.flatMap((l) => (l.hidden ? [] : buckets.get(l.id)!));
}

/** A new stroke on `layerId` can go straight onto the cached layer: nothing visible is drawn above it, and its layer is opaque. */
export function canAppend(layers: Layer[], layerId: string, strokes: { layer?: string }[]): boolean {
  const i = layers.findIndex((l) => l.id === layerId);
  const l = layers[i];
  if (!l || l.hidden || l.opacity < 1) return false;
  const above = new Set(layers.slice(i + 1).filter((x) => !x.hidden).map((x) => x.id));
  return !strokes.some((s) => above.has(layerOf(s.layer, layers)));
}

/** Why a stroke can't start on this layer, or null if it can. */
export function beginAllowed(l: Layer): "locked" | "hidden" | null {
  return l.hidden ? "hidden" : l.locked ? "locked" : null;
}

export function layerMap(l: Layer): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries(l)) m.set(k, v);
  return m;
}
