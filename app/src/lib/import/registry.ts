/**
 * Importers: notes from other apps. Each turns a file's bytes into a new note. Built-ins register
 * in builtins.ts; a plugin registers its own the same way. Strata's own files (.strata) and PDFs
 * open through the tabs as before; they are listed here only for the file picker.
 */
import type { Imported } from "../pdf/import";

export interface Importer {
  id: string;
  label: string;
  /** Extensions, lower case, without the dot. */
  exts: string[];
  /** The note; throws with a short reason when the file can't be read. */
  run(bytes: Uint8Array, name: string, ctx: { template: string }): Promise<Imported>;
}

const registry: Importer[] = [];

export function registerImporter(i: Importer) {
  const at = registry.findIndex((r) => r.id === i.id);
  if (at >= 0) registry[at] = i;
  else registry.push(i);
}

export function importers(): readonly Importer[] {
  return registry;
}

export function importerFor(path: string): Importer | null {
  const ext = /\.([^./\\]+)$/.exec(path)?.[1]?.toLowerCase();
  return (ext && registry.find((i) => i.exts.includes(ext))) || null;
}

/** Everything the Import picker accepts. */
export function IMPORT_EXTS(): string[] {
  return ["strata", "pdf", ...registry.flatMap((i) => i.exts)];
}
