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
  /** Whether bytes are this format, for paths without an extension (Android content URIs). */
  sniff?(bytes: Uint8Array): Promise<boolean>;
}

const registry: Importer[] = [];

/** Adds an importer (replacing one with the same id); returns its unregister. */
export function registerImporter(i: Importer): () => void {
  const at = registry.findIndex((r) => r.id === i.id);
  if (at >= 0) registry[at] = i;
  else registry.push(i);
  return () => void (registry.includes(i) && registry.splice(registry.indexOf(i), 1));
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

/** The importer whose format the bytes are in, or null. */
export async function importerForBytes(bytes: Uint8Array): Promise<Importer | null> {
  for (const i of registry) if (i.sniff && (await i.sniff(bytes).catch(() => false))) return i;
  return null;
}

/** "C:\\notes\\Lecture.rnote" -> "Lecture": the title an imported note takes. */
export function importTitle(path: string, exts: string[]): string {
  const name = decodeURIComponent(path.split(/[\\/]/).pop() ?? path);
  const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase();
  return (ext && exts.includes(ext) ? name.slice(0, -ext.length - 1) : name).trim() || "Untitled";
}
