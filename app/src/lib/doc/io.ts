import { invoke } from "@tauri-apps/api/core";
import type { Identity, Revision, ShareKey } from "./manifest";

/** Mirrors `strata_format::Manifest`. */
export interface Manifest {
  formatVersion: number;
  appVersion: string;
  title: string;
  pages: string[];
  thumbnails: Record<string, string>;
  modified: number;
  /** Absent in files written before v0.7. */
  docId?: string;
  revisions?: Revision[];
  /** Absent until the note is first shared (phase 9). */
  /** Only in files from before v0.11; `openPaths` moves them out. */
  shareKeys?: ShareKey[];
}

/** A note's identity from its manifest, with defaults for older files. */
export function identityOf(m: Manifest): Identity {
  return { docId: m.docId ?? "", revisions: m.revisions ?? [] };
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

function split(b: Uint8Array): { deflated: boolean; f: FileData } {
  const hlen = new DataView(b.buffer, b.byteOffset).getUint32(0, true);
  const h = JSON.parse(new TextDecoder().decode(b.subarray(4, 4 + hlen)));
  let at = 4 + hlen;
  const take = (n: number) => b.subarray(at, (at += n));
  const doc = take(h.doc);
  const files = new Map<string, Uint8Array>((h.files as [string, number][]).map(([name, n]) => [name, take(n)]));
  return { deflated: h.deflated === true, f: { manifest: h.manifest, doc, files } };
}

export const unframe = (b: Uint8Array): FileData => split(b).f;

/** A frame from `open_document`. The doc may come still deflated (raw deflate), which is
 * cheaper to pass over IPC than inflating it natively; it is inflated here. */
export async function openFrame(b: Uint8Array): Promise<FileData> {
  const { deflated, f } = split(b);
  if (!deflated) return f;
  const s = new Blob([f.doc as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return { ...f, doc: new Uint8Array(await new Response(s).arrayBuffer()) };
}

export async function readNote(path: string): Promise<FileData> {
  return openFrame(new Uint8Array(await invoke<ArrayBuffer>("open_document", { path })));
}

export async function writeNote(path: string, d: FileData): Promise<void> {
  await invoke("save_document", frame(d, path));
}

/** Any file's bytes: a PDF, an image. Paths or Android content URIs. */
export async function readBytes(path: string): Promise<Uint8Array> {
  return new Uint8Array(await invoke<ArrayBuffer>("read_bytes", { path }));
}

/** Writes a whole file (atomically for plain paths). Body: [u32 LE path length][path][bytes]. */
export async function writeBytes(path: string, bytes: Uint8Array): Promise<void> {
  const p = new TextEncoder().encode(path);
  const out = new Uint8Array(4 + p.length + bytes.length);
  new DataView(out.buffer).setUint32(0, p.length, true);
  out.set(p, 4);
  out.set(bytes, 4 + p.length);
  await invoke("write_bytes", out);
}

/** Writes a zip of `[name, bytes, stored]` entries, in order (OpenRaster wants `mimetype` first and stored). */
export async function writeZip(path: string, entries: [string, Uint8Array, boolean][]): Promise<void> {
  const header = new TextEncoder().encode(JSON.stringify({ path, entries: entries.map(([n, b, s]) => [n, b.length, s]) }));
  const out = new Uint8Array(4 + header.length + entries.reduce((n, [, b]) => n + b.length, 0));
  new DataView(out.buffer).setUint32(0, header.length, true);
  out.set(header, 4);
  let at = 4 + header.length;
  for (const [, b] of entries) {
    out.set(b, at);
    at += b.length;
  }
  await invoke("write_zip", out);
}

export const recoveryDir = () => invoke<string>("recovery_dir");
export const listRecovery = () => invoke<string[]>("list_recovery");
export const discardRecovery = (path: string) => invoke<void>("discard_recovery", { path });
/** Tells sync a tab opened (with its Yjs state vector) or closed `path`. Silent outside the app. */
export const syncSetOpen = (path: string, open: boolean, state?: Uint8Array) =>
  native ? invoke<void>("sync_set_open", { path, open, state: state ? [...state] : null }).catch(() => {}) : Promise.resolve();
/** Tells sync a tab wrote `path`. */
export const syncSaved = (path: string) => (native ? invoke<void>("sync_saved", { path }).catch(() => {}) : Promise.resolve());
/** A note's share keys on this device, which sync shares with this person's other devices. */
export const shareKeysGet = (docId: string) => invoke<ShareKey[]>("share_keys_get", { docId });
export const shareKeysAdd = (docId: string, keys: ShareKey[]) => invoke<ShareKey[]>("share_keys_add", { docId, keys });
export const syncNow = () => (native ? invoke<void>("sync_now").catch(() => {}) : Promise.resolve());

/** What happened when the notes folder moved (mirrors `notes_dir::MoveOutcome`). */
export type MoveOutcome = { kind: "nothing" } | { kind: "moved"; from: string; to: string } | { kind: "targetNotEmpty"; kept: string };
/** Window event after Settings moved the notes folder; detail is `[from, to]`. */
export const NOTES_MOVED = "strata:notes-moved";
export const notesDirGet = () => invoke<string>("notes_dir_get");
export const notesDirSet = (path: string) => invoke<MoveOutcome>("notes_dir_set", { path });
/** The launch-time move out of Documents, once; null afterwards. */
export const notesMoveResult = () => invoke<MoveOutcome | null>("notes_move_result");

/** `p` after each `[from, to]` folder move: the folder itself or anything under it. */
export function remapPath(p: string, pairs: [string, string][]): string {
  for (const [from, to] of pairs) {
    if (p === from) return to;
    if (p.startsWith(from + "\\") || p.startsWith(from + "/")) return to + p.slice(from.length);
  }
  return p;
}

/** A free path in the default notes folder (~/Strata on desktop). */
/** A path for a new note; with `replace`, a note already named `title` goes to the Bin and its name is reused. */
export const newNotePath = (title: string, folder?: string | null, replace = false) =>
  invoke<string>("new_note_path", { title, folder: folder || null, replace });
export const startupPaths = () => invoke<string[]>("startup_paths");

/** "C:\\notes\\Trip.strata" or a content:// URI -> "Trip". */
export function titleFromPath(path: string): string {
  const name = decodeURIComponent(path.split(/[\\/]/).pop() ?? path);
  return name.replace(/\.(strata|pdf)$/i, "") || "Untitled";
}

// ---- library (src-tauri/src/library.rs) ----

export interface LibFolder {
  path: string;
  parent: string;
  name: string;
  color: string | null;
  /** Default template for new notes here and below; null inherits. */
  template: string | null;
}

export interface LibNote {
  path: string;
  folder: string;
  name: string;
  title: string;
  modified: number;
  created: number;
  pages: number;
  thumb: string | null;
  error: string | null;
  pinned?: boolean;
  tags?: string[];
}

export interface Library {
  root: string;
  folders: LibFolder[];
  notes: LibNote[];
}

export interface Trashed {
  id: string;
  name: string;
  original: string;
  deleted: number;
  isDir: boolean;
}

export const lib = {
  scan: () => invoke<Library>("library_scan"),
  entry: async (path: string, name: string) => new Uint8Array(await invoke<ArrayBuffer>("library_entry", { path, name })),
  mkdir: (parent: string, name: string) => invoke<string>("library_mkdir", { parent, name }),
  rename: (path: string, name: string) => invoke<string>("library_rename", { path, name }),
  move: (paths: string[], dest: string) => invoke<[string, string][]>("library_move", { paths, dest }),
  setNote: (path: string, patch: { pinned?: boolean; tags?: string[] }) => invoke<void>("library_set_note", { path, ...patch }),
  setColor: (path: string, color: string | null) => invoke<void>("library_set_color", { path, color }),
  setTemplate: (path: string, template: string | null) => invoke<void>("library_set_template", { path, template }),
  trash: (paths: string[]) => invoke<void>("library_trash", { paths }),
  bin: () => invoke<Trashed[]>("library_bin"),
  restore: (ids: string[]) => invoke<string[]>("library_restore", { ids }),
  purge: (ids: string[]) => invoke<void>("library_purge", { ids }),
};
