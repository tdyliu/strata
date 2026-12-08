import { invoke } from "@tauri-apps/api/core";

/** Mirrors `strata_format::Manifest`. */
export interface Manifest {
  formatVersion: number;
  appVersion: string;
  title: string;
  pages: string[];
  thumbnails: Record<string, string>;
  modified: number;
}

export interface FileData {
  manifest: Manifest;
  /** Yjs state. */
  doc: Uint8Array;
  /** Entries under assets/, thumbs/ and snapshots/. */
  files: Map<string, Uint8Array>;
}

/** Running inside Tauri (not a plain browser tab, e.g. the Playwright smoke test). */
export const native = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Same layout as `frame` in src-tauri/src/lib.rs: [u32 LE header length][header JSON][doc][files...]. */
export function frame(d: FileData, path?: string): Uint8Array {
  const files = [...d.files];
  const header = new TextEncoder().encode(
    JSON.stringify({ path, manifest: d.manifest, doc: d.doc.length, files: files.map(([n, b]) => [n, b.length]) }),
  );
  const parts = [d.doc, ...files.map(([, b]) => b)];
  const out = new Uint8Array(4 + header.length + parts.reduce((n, p) => n + p.length, 0));
  new DataView(out.buffer).setUint32(0, header.length, true);
  out.set(header, 4);
  let at = 4 + header.length;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

export function unframe(b: Uint8Array): FileData {
  const hlen = new DataView(b.buffer, b.byteOffset).getUint32(0, true);
  const h = JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + hlen)));
  let at = 4 + hlen;
  const take = (n: number) => b.subarray(at, (at += n));
  const doc = take(h.doc);
  const files = new Map<string, Uint8Array>((h.files as [string, number][]).map(([name, n]) => [name, take(n)]));
  return { manifest: h.manifest, doc, files };
}

export async function readNote(path: string): Promise<FileData> {
  const buf = await invoke<ArrayBuffer>("open_document", { path });
  return unframe(new Uint8Array(buf));
}

export async function writeNote(path: string, d: FileData): Promise<void> {
  await invoke("save_document", frame(d, path));
}

export const recoveryDir = () => invoke<string>("recovery_dir");
export const listRecovery = () => invoke<string[]>("list_recovery");
export const discardRecovery = (path: string) => invoke<void>("discard_recovery", { path });
/** A free path in the default notes folder (Documents/Strata on desktop). */
export const newNotePath = (title: string) => invoke<string>("new_note_path", { title });
export const startupPaths = () => invoke<string[]>("startup_paths");

/** "C:\\notes\\Trip.strata" or a content:// URI -> "Trip". */
export function titleFromPath(path: string): string {
  const name = decodeURIComponent(path.split(/[\\/]/).pop() ?? path);
  return name.replace(/\.strata$/i, "") || "Untitled";
}
