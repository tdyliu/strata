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

/** The web app: notes live in the browser's private storage (docs/WEB-APP.md). */
export const web = !native && typeof navigator !== "undefined" && typeof navigator.storage?.getDirectory === "function";
/** Notes can be saved here: the native apps, or the web app. Updates and the notes folder stay native-only. */
export const canSave = native || web;
/** The web app's Microsoft registration, for OneDrive (docs/WEB-APP.md). Test builds use a stand-in. */
export const MICROSOFT_ID: string = import.meta.env?.VITE_STRATA_MICROSOFT_ID || (import.meta.env?.VITE_STRATA_FIXTURE === "1" ? "fixture" : "");
/** Notes can sync here: the native apps, or a web app built with that registration. */
export const canSync = native || (web && !!MICROSOFT_ID && typeof navigator.locks?.request === "function");
/** Runs a sync command: the Rust service, or the web app's own with the same names. */
export async function syncCall<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (native) return invoke<T>(cmd, args);
  if (!canSync) throw new Error("sync isn't available here");
  const { webSync } = await import("../web/sync/service");
  // Fails with plain text, as the Rust commands do.
  return webSync.commands[cmd](args).catch((e) => Promise.reject(e instanceof Error ? e.message : String(e))) as Promise<T>;
}
const quiet = (cmd: string, args?: Record<string, unknown>) => (canSync ? syncCall<void>(cmd, args).catch(() => {}) : Promise.resolve());

let store: Promise<{ fs: import("../web/fs").Fs; lib: import("../web/library").WebLibrary }> | null = null;
/** The web app's file system and library, loaded on first use. Tests may swap in their own. */
export function webStore() {
  store ??= Promise.all([import("../web/fs"), import("../web/library")]).then(([f, l]) => {
    const fs = new f.OpfsFs();
    void navigator.storage.persist?.(); // ask the browser not to clear notes to free space
    return { fs, lib: new l.WebLibrary(fs) };
  });
  return store;
}
export const setWebStore = (s: Awaited<ReturnType<typeof webStore>>) => void (store = Promise.resolve(s));
const RECOVERY = "/recovery";
/** Web app: picked files waiting to become notes (PDFs until first saved), and export scratch. */
export const IMPORTS = "/imports";
export const writeWebFile = async (path: string, bytes: Uint8Array) => (await webStore()).fs.write(path, bytes);
export const removeWebFile = async (path: string) => (await webStore()).fs.remove(path);
export const SHARE_KEYS = "/share-keys.json";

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
  if (!native) {
    const { fs } = await webStore();
    const { readStrata } = await import("../web/strata");
    return readStrata(await fs.read(path));
  }
  return openFrame(new Uint8Array(await invoke<ArrayBuffer>("open_document", { path })));
}

export async function writeNote(path: string, d: FileData): Promise<void> {
  if (!native) {
    const { fs } = await webStore();
    const { writeStrata } = await import("../web/strata");
    return fs.write(path, await writeStrata(d));
  }
  await invoke("save_document", frame(d, path));
}

/** Any file's bytes: a PDF, an image. Paths or Android content URIs. */
export async function readBytes(path: string): Promise<Uint8Array> {
  if (!native) return (await webStore()).fs.read(path);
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

export const recoveryDir = () => (native ? invoke<string>("recovery_dir") : Promise.resolve(RECOVERY));
export async function listRecovery(): Promise<string[]> {
  if (native) return invoke<string[]>("list_recovery");
  const { fs } = await webStore();
  const found = await fs.list(RECOVERY).catch(() => []);
  return found.filter((e) => !e.dir && e.name.endsWith(".strata")).map((e) => `${RECOVERY}/${e.name}`).sort();
}
export async function discardRecovery(path: string): Promise<void> {
  if (native) return invoke<void>("discard_recovery", { path });
  if (!path.startsWith(`${RECOVERY}/`) || path.slice(RECOVERY.length + 1).includes("/")) throw new Error("not a recovery file");
  await (await webStore()).fs.remove(path);
}
/** Tells sync a tab opened (with its Yjs state vector) or closed `path`. Silent outside the app. */
export const syncSetOpen = (path: string, open: boolean, state?: Uint8Array) =>
  quiet("sync_set_open", { path, open, state: state ? (native ? [...state] : state) : null });
/** Tells sync a tab wrote `path`. */
export const syncSaved = (path: string) => quiet("sync_saved", { path });
/** A note's share keys on this device, which sync shares with this person's other devices. */
async function webKeys(): Promise<Record<string, ShareKey[]>> {
  const { fs } = await webStore();
  return fs.read(SHARE_KEYS).then((b) => JSON.parse(new TextDecoder().decode(b)), () => ({}));
}
export const shareKeysGet = async (docId: string) => (native ? invoke<ShareKey[]>("share_keys_get", { docId }) : ((await webKeys())[docId] ?? []));
export async function shareKeysAdd(docId: string, keys: ShareKey[]): Promise<ShareKey[]> {
  if (native) return invoke<ShareKey[]>("share_keys_add", { docId, keys });
  const all = await webKeys();
  const had = all[docId] ?? [];
  all[docId] = [...had, ...keys.filter((k) => !had.some((h) => h.pub === k.pub))];
  await (await webStore()).fs.write(SHARE_KEYS, new TextEncoder().encode(JSON.stringify(all)));
  return all[docId];
}
export const syncNow = () => quiet("sync_now");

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
export const newNotePath = async (title: string, folder?: string | null, replace = false) =>
  native ? invoke<string>("new_note_path", { title, folder: folder || null, replace }) : (await webStore()).lib.newNotePath(title, folder || null, replace);
export const startupPaths = () => (native ? invoke<string[]>("startup_paths") : Promise.resolve([]));

/** The folder a path is in. */
export const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")));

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

/** Native: the Rust library. Web: the same operations on the browser's storage (web/library.ts). */
const w = async () => (await webStore()).lib;
/** The web library changed files itself: sync follows (the Rust library tells its own). */
async function told<T>(r: Promise<T>, pairs: (r: T) => [string, string][] = () => []): Promise<T> {
  const v = await r;
  const moved = pairs(v);
  void (moved.length ? quiet("sync_moved", { pairs: moved }) : quiet("sync_now"));
  return v;
}
export const lib = {
  scan: async () => (native ? invoke<Library>("library_scan") : (await w()).scan()),
  entry: async (path: string, name: string) =>
    native ? new Uint8Array(await invoke<ArrayBuffer>("library_entry", { path, name })) : (await w()).entry(path, name),
  mkdir: async (parent: string, name: string) => (native ? invoke<string>("library_mkdir", { parent, name }) : (await w()).mkdir(parent, name)),
  rename: async (path: string, name: string) => (native ? invoke<string>("library_rename", { path, name }) : told((await w()).rename(path, name), (to) => [[path, to]])),
  move: async (paths: string[], dest: string) => (native ? invoke<[string, string][]>("library_move", { paths, dest }) : told((await w()).move(paths, dest), (p) => p)),
  setNote: async (path: string, patch: { pinned?: boolean; tags?: string[] }) =>
    native ? invoke<void>("library_set_note", { path, ...patch }) : (await w()).setNote(path, patch),
  setColor: async (path: string, color: string | null) => (native ? invoke<void>("library_set_color", { path, color }) : (await w()).setColor(path, color)),
  setTemplate: async (path: string, template: string | null) =>
    native ? invoke<void>("library_set_template", { path, template }) : (await w()).setTemplate(path, template),
  trash: async (paths: string[]) => (native ? invoke<void>("library_trash", { paths }) : told((await w()).trash(paths))),
  bin: async () => (native ? invoke<Trashed[]>("library_bin") : (await w()).bin()),
  restore: async (ids: string[]) => (native ? invoke<string[]>("library_restore", { ids }) : told((await w()).restore(ids))),
  purge: async (ids: string[]) => (native ? invoke<void>("library_purge", { ids }) : (await w()).purge(ids)),
};
