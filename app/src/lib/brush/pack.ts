import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type { BrushLibrary } from "./library.svelte";

const FILTERS = [{ name: "Strata brushes", extensions: ["strata-brushes"] }];

/** A pack's `pack.json` for the given sets, and the images (sha-256 names) its brushes use. */
export function packOf(lib: BrushLibrary, setIds: string[], brushIds?: string[]): { json: string; assets: string[] } {
  const sets = lib.sets
    .filter((s) => setIds.includes(s.id))
    .map((s) => (brushIds ? { ...s, brushes: s.brushes.filter((b) => brushIds.includes(b.id)) } : s));
  const assets = new Set<string>();
  for (const s of sets) for (const b of s.brushes) for (const sha of [b.def.tip.image, b.def.grain.image]) if (sha) assets.add(sha);
  return { json: JSON.stringify({ v: 1, sets }), assets: [...assets] };
}

/** Asks where to save, then writes a `.strata-brushes` pack of the given sets. */
export async function exportPack(lib: BrushLibrary, setIds: string[], brushIds?: string[]): Promise<void> {
  const name = (brushIds?.length === 1 && lib.find(brushIds[0])?.def.name) || lib.sets.find((s) => s.id === setIds[0])?.name || "Brushes";
  const path = await save({ defaultPath: `${name}.strata-brushes`, filters: FILTERS });
  if (!path) return;
  await invoke("brushpack_export", { path, ...packOf(lib, setIds, brushIds) });
}

/** Asks for a pack and adds its sets to the library; returns the number of brushes added. */
export async function importPack(lib: BrushLibrary): Promise<number> {
  const path = await open({ filters: FILTERS });
  if (!path) return 0;
  return lib.importSets(await invoke<string>("brushpack_import", { path }));
}
