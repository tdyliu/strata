/**
 * `.strata` files in the browser, following `crates/strata-format` (docs/FORMAT.md): the same entries,
 * order, compression and checks, so a note written here opens in the native apps and back.
 */
import type { FileData, Manifest } from "../doc/io";
import { entryBytes, readZip, writeZip, type ZipInput } from "./zip";

export const MIME = "application/vnd.strata.notes+zip";
export const FORMAT_VERSION = 5;
const FOLDERS = ["assets/", "thumbs/", "snapshots/"];

/** An entry name the format allows besides the fixed three. */
export function allowed(name: string): boolean {
  return (
    FOLDERS.some((f) => name.length > f.length && name.startsWith(f)) &&
    !name.split("/").some((s) => s === "" || s === "." || s === "..") &&
    !name.includes("\\")
  );
}

/** Brings an older manifest up to FORMAT_VERSION (as `migrate` in strata-format: 1 to 5 need no changes). */
function migrate(m: Record<string, unknown>): Manifest {
  const v = m.formatVersion;
  if (typeof v !== "number") throw new Error("not a Strata file: manifest has no formatVersion");
  if (v > FORMAT_VERSION) throw new Error(`made by a newer Strata (format ${v}, this app reads up to ${FORMAT_VERSION}); update Strata to open it`);
  const defaults: Partial<Manifest> = { title: "", thumbnails: {}, modified: 0, docId: "", revisions: [] };
  return { ...defaults, ...(m as unknown as Manifest), formatVersion: FORMAT_VERSION };
}

export async function writeStrata(d: FileData): Promise<Uint8Array> {
  const enc = new TextEncoder();
  // Never written by this app (share keys live outside notes), and dropped if a caller passes them.
  const { shareKeys: _drop, ...manifest } = d.manifest;
  const entries: ZipInput = [
    ["mimetype", enc.encode(MIME), true],
    ["manifest.json", enc.encode(JSON.stringify({ ...manifest, formatVersion: FORMAT_VERSION })), false],
    ["doc.yjs", d.doc, false],
  ];
  // Sorted, like the Rust side's BTreeMap. Snapshots deflate; images and thumbnails are already compressed.
  for (const [name, bytes] of [...d.files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!allowed(name)) throw new Error(`entry name not allowed: ${name}`);
    entries.push([name, bytes, !name.startsWith("snapshots/")]);
  }
  return writeZip(entries);
}

function open(b: Uint8Array) {
  const entries = readZip(b);
  const by = new Map(entries.map((e) => [e.name, e]));
  const need = async (name: string) => {
    const e = by.get(name);
    if (!e) throw new Error("not a Strata file: missing entry");
    return entryBytes(e);
  };
  return { entries, need };
}

async function manifestOf(need: (n: string) => Promise<Uint8Array>): Promise<Manifest> {
  if (new TextDecoder().decode(await need("mimetype")) !== MIME) throw new Error("not a Strata file: wrong mimetype");
  return migrate(JSON.parse(new TextDecoder().decode(await need("manifest.json"))));
}

export async function readStrata(b: Uint8Array): Promise<FileData> {
  const { entries, need } = open(b);
  const manifest = await manifestOf(need);
  const doc = await need("doc.yjs");
  const files = new Map<string, Uint8Array>();
  for (const e of entries) {
    if (e.dir || e.name === "mimetype" || e.name === "manifest.json" || e.name === "doc.yjs") continue;
    if (!allowed(e.name)) throw new Error(`entry name not allowed: ${e.name}`);
    files.set(e.name, await entryBytes(e));
  }
  return { manifest, doc, files };
}

/** Just the manifest, for listing notes. */
export const readStrataManifest = (b: Uint8Array) => manifestOf(open(b).need);

/** One entry under assets/, thumbs/ or snapshots/, or null. */
export async function readStrataEntry(b: Uint8Array, name: string): Promise<Uint8Array | null> {
  if (!allowed(name)) throw new Error(`entry name not allowed: ${name}`);
  const e = readZip(b).find((x) => x.name === name);
  return e ? entryBytes(e) : null;
}
