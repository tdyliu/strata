/**
 * The sync loop's work: reconcile the synced folders with the server, one file at a time. A port of
 * `crates/strata-sync/src/engine.rs` onto the web app's storage: the same steps in the same order, so
 * the native apps and the web app agree about every conflict.
 *
 * Never writes a note open in a tab: that note gets the missing Yjs update through a "remote" event
 * instead, and the tab's next save uploads.
 */
import type { FileStatus } from "../../doc/sync.svelte";
import type { FileData } from "../../doc/io";
import type { ShareKey } from "../../doc/manifest";
import { fileStem, shownTitle } from "../library";
import { join, type Fs } from "../fs";
import { readStrata, readStrataManifest, writeStrata } from "../strata";
import { failed, isNote, nameOf, parent, plan, ProviderError, SyncState, type Action, type Cond, type Seen, type SyncProvider } from "./core";
import { DifferentDoc, latestDevice, mergeNotes, missingUpdate } from "./merge";

/** Server folder that holds deleted files, by day: `.strata-trash/<YYYY-MM-DD>/<ms>/<path>`. */
export const SERVER_TRASH = ".strata-trash";
export const KEYS_FILE = ".strata-keys.json";
const TRASH_DAYS = 30;
const DAY_MS = 86_400_000;
/** How often a file is retried when the server changes under an upload. */
const RETRIES = 3;

export type SyncEvent =
  /** Another device's folder or note now syncs here too. */
  | { kind: "scope" }
  | { kind: "status"; path: string; status: FileStatus }
  /** Ink from another device for a note open in a tab. */
  | { kind: "remote"; path: string; update: Uint8Array; device: string }
  /** Both sides changed a file that can't merge: the local one now lives at `copy`. */
  | { kind: "conflict"; path: string; copy: string }
  /** A local file gave its name to another, or follows a rename; `meta`: its pin and tags move along too. */
  | { kind: "moved"; from: string; to: string; title: string | null; meta: boolean }
  /** Share keys from another device arrived. */
  | { kind: "keys" }
  /** Deleted on another device: moved to the local bin. */
  | { kind: "trashed"; path: string };
type Emit = (e: SyncEvent) => void;

export type ShareKeys = Record<string, ShareKey[]>;
/** Where this device keeps share keys. `add` returns them all. */
export interface KeyStore {
  load(): Promise<ShareKeys>;
  add(more: ShareKeys): Promise<ShareKeys>;
}

/** The server changed under an upload: look again. */
class Retry extends Error {}
/** Held until its tab closes. */
class Defer extends Error {}

/** What changes the local file. */
const WRITES = new Set<Action>(["merge", "download", "resurrect", "conflictCopy", "trashLocal"]);

const sha256 = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))].map((x) => x.toString(16).padStart(2, "0")).join("");

/** Every key on either side; `a`'s come first. */
export function unionKeys(a: ShareKeys, b: ShareKeys): ShareKeys {
  const out = structuredClone(a);
  for (const [id, keys] of Object.entries(b)) {
    const have = (Object.hasOwn(out, id) ? out[id] : (out[id] = []));
    for (const k of keys) if (!have.some((x) => x.pub === k.pub)) have.push(k);
  }
  return out;
}
const count = (k: ShareKeys) => Object.values(k).reduce((n, l) => n + l.length, 0);
/** `union` only ever adds, so equal sizes mean nothing was missing. */
const lacks = (a: ShareKeys, b: ShareKeys) => count(unionKeys(a, b)) !== count(a);

export interface EngineOptions {
  fs: Fs;
  /** The notes folder. */
  root: string;
  provider: SyncProvider;
  state: SyncState;
  saveState: (s: SyncState) => Promise<void>;
  keys: KeyStore;
  device: string;
  /** How a file deleted on another device leaves this one (the library's bin). */
  trashLocal: (abs: string) => Promise<void>;
  /** The file is open in another window of the app, which this engine can't send ink to. */
  elsewhere?: (rel: string) => Promise<boolean>;
  now?: () => number;
}

export class SyncEngine {
  /** Notes open in tabs, with the Yjs state vector each tab holds. */
  readonly open = new Map<string, Uint8Array | undefined>();
  /** Last status sent per file; only changes are emitted. */
  private last = new Map<string, string>();
  /** rel -> stamp and sha-256, so unchanged files aren't read again every sweep. */
  private hashes = new Map<string, { stamp: string; hash: string }>();
  /** Notes on the server that this device doesn't have, looked up once per sweep when needed. */
  private strangers: { path: string; docId: string; title: string }[] | null = null;
  /** Open notes just renamed here: left alone until their tab has followed. */
  private settling = new Set<string>();
  /** Notes just written here, and when: a tab that read the file a moment earlier lacks that ink. */
  private wrote = new Map<string, number>();
  /** The server's keys tag, and how many keys there were, when last compared. */
  private keysSeen: { etag: string; count: number } | null = null;
  private now: () => number;

  constructor(private o: EngineOptions) {
    this.now = o.now ?? Date.now;
  }
  private get fs() {
    return this.o.fs;
  }
  private get server() {
    return this.o.provider;
  }
  get state() {
    return this.o.state;
  }
  private abs = (rel: string) => join(this.o.root, rel);

  /** A tab opened `rel`, holding `have`. */
  async opened(rel: string, have: Uint8Array | undefined, emit: Emit) {
    this.open.set(rel, have);
    if (!have || this.now() - (this.wrote.get(rel) ?? -Infinity) > 60_000) return;
    const note = await this.fs.read(this.abs(rel)).then(readStrata).catch(() => null);
    if (note) emit({ kind: "remote", path: rel, update: missingUpdate(have, note), device: latestDevice(note) });
  }

  /** Changes what syncs, and saves it. */
  async edit(f: (s: SyncState) => void) {
    f(this.state);
    for (const p of [...this.last.keys()]) if (!this.state.isSynced(p)) this.last.delete(p);
    await this.o.saveState(this.state);
  }

  /** Queued work first, then every file in the synced folders on either side. Throws when offline or signed out. */
  sweep = (emit: Emit) => this.finishing(emit, () => this.sweepInner(emit));

  /** Looks only at notes open in tabs (cheap: one request each), for near-live ink. */
  checkOpen = (emit: Emit) =>
    this.finishing(emit, async () => {
      for (const rel of [...this.open.keys()].filter((p) => this.state.isSynced(p))) {
        const etag = (await this.server.stat(rel))?.etag ?? null;
        if (etag !== null && etag !== this.state.files.get(rel)?.etag) await this.syncOne(rel, { etag }, emit);
      }
    });

  private async finishing(emit: Emit, work: () => Promise<void>) {
    try {
      await work();
    } catch (e) {
      const status: FileStatus = failed(e, "offline") ? { state: "offline" } : { state: "error", message: messageOf(e) };
      const queued = this.state.queue.map((q) => (q.op === "move" ? q.from : q.path));
      for (const p of new Set([...this.state.files.keys(), ...queued])) this.status(p, status, emit);
      throw e;
    } finally {
      await this.o.saveState(this.state);
    }
  }

  private async sweepInner(emit: Emit) {
    const s = this.state;
    this.strangers = null;
    this.settling.clear();
    // Notes matter more than keys: only a dead connection stops the sweep.
    await this.syncKeys(emit).catch((e) => {
      if (failed(e, "offline", "auth")) throw e;
    });
    for (const op of [...s.queue]) {
      if (op.op === "move") await this.moveRemote(op.from, op.to, emit);
      // An upload queued before sync was turned off here is dropped.
      else if (s.isSynced(op.path)) await this.syncOne(op.path, null, emit);
      s.queue = s.queue.filter((q) => q !== op);
    }
    const remote = new Map<string, string>();
    // The library's top, whether or not loose notes sync, to find what other devices added.
    const dirs = ["", ...[...s.folders].filter(Boolean)];
    const listed = new Set<string>();
    for (let f = dirs.pop(); f !== undefined; f = dirs.pop()) {
      if (listed.has(f)) continue;
      listed.add(f);
      const all = await this.server.list(f).catch(orNull);
      if (!all) continue;
      const found = all.filter((e) => !skipped(e.path));
      if (f && found.some((e) => !e.isDir) && (await this.isNewHere(f))) {
        await this.fs.mkdir(this.abs(f));
        s.setFolder(f, true);
        emit({ kind: "scope" });
      }
      for (const e of found) {
        if (e.isDir) {
          if (!s.off.has(e.path) && !hidden(e.path)) dirs.push(e.path);
          continue;
        }
        // A file added on its own elsewhere, in a folder that doesn't sync here.
        if (!hidden(e.path) && !s.off.has(f) && !s.off.has(e.path) && !s.isSynced(e.path)) {
          await this.makeRoom(e.path, emit);
          s.setNote(e.path, true);
          emit({ kind: "scope" });
        }
        if (s.isSynced(e.path)) remote.set(e.path, e.etag);
      }
    }
    const all = [...new Set([...remote.keys(), ...(await this.listLocal()), ...s.notes, ...[...s.files.keys()].filter((p) => s.isSynced(p))])].sort();
    // Files gone from the server first: a note may only have a new name, which is then not a new note.
    const gone = (p: string) => s.files.has(p) && !remote.has(p);
    for (const rel of [...all.filter(gone), ...all.filter((p) => !gone(p))]) {
      if (this.settling.has(rel)) continue;
      // Missing from a list isn't proof of a deletion, so a file synced before is asked for by name.
      const etag = remote.get(rel) ?? null;
      const unsure = etag === null && (s.files.has(rel) || !listed.has(parent(rel)));
      await this.syncOne(rel, unsure ? null : { etag }, emit);
    }
    await this.purgeTrash();
  }

  /** Gives this device and the server each other's share keys. */
  private async syncKeys(emit: Emit) {
    for (let i = 0; i <= RETRIES; i++) {
      let etag = (await this.server.stat(KEYS_FILE))?.etag ?? null;
      const mine = await this.o.keys.load();
      if (etag !== null && this.keysSeen?.etag === etag && this.keysSeen.count === count(mine)) return;
      if (etag === null && !count(mine)) return;
      let theirs: ShareKeys = {};
      if (etag !== null) {
        const got = await this.server.get(KEYS_FILE);
        etag = got.etag;
        theirs = readKeys(got.bytes); // unreadable (a newer app's, perhaps): throws, so it's left alone
      }
      const all = await this.o.keys.add(theirs);
      if (lacks(mine, theirs)) emit({ kind: "keys" });
      if (etag === null || lacks(theirs, all)) {
        try {
          etag = await this.server.put(KEYS_FILE, new TextEncoder().encode(JSON.stringify(all)), etag === null ? null : { ifMatch: etag });
        } catch (e) {
          if (failed(e, "precondition")) continue;
          throw e;
        }
      }
      this.keysSeen = { etag, count: count(all) };
      return;
    }
  }

  /**
   * A file from another device is about to take `rel`. A different one already here under that name was
   * never meant to sync, so it's renamed on this device and stays off the server. The same note (or an
   * identical file) stays where it is and links up.
   */
  private async makeRoom(rel: string, emit: Emit) {
    if ((await this.localHash(rel)) === null) return;
    const local = await this.fs.read(this.abs(rel));
    const remote = (await this.server.get(rel)).bytes;
    if ((await sha256(local)) === (await sha256(remote))) return;
    if (isNote(rel)) {
      try {
        mergeNotes(await readStrata(local), await readStrata(remote), this.now());
        return;
      } catch {
        /* two different notes */
      }
    }
    // If it can't be renamed, it's left as it is and both are kept later instead.
    await this.stepAside(rel, emit).catch((e) => {
      if (e instanceof ProviderError) throw e;
    });
  }

  /**
   * Renames the server's copy after a rename here, in one step, so other devices never see both names or
   * neither. Ink they added under the old name comes along and merges.
   */
  private async moveRemote(from: string, to: string, emit: Emit) {
    const s = this.state;
    const free =
      (await this.localHash(from)) === null && (await this.localHash(to)) !== null && s.isSynced(to) && (await this.server.stat(to)) === null;
    const old = (await this.server.stat(from))?.etag ?? null;
    if (!free || old === null) {
      await this.syncOne(from, null, emit);
      if (s.isSynced(to)) await this.syncOne(to, null, emit);
      return;
    }
    await this.server.rename(from, to);
    this.last.delete(from);
    const base = s.files.get(from);
    s.files.delete(from);
    // A note is compared with what's there now; another file is only known unchanged by its tag.
    if (base && !isNote(to) && old === base.etag) {
      const now = await this.server.stat(to);
      if (now) s.files.set(to, { etag: now.etag, hash: base.hash });
    }
    await this.syncOne(to, null, emit);
  }

  /**
   * A synced note's name is gone from the server. If the same note (by id) is there under a name this
   * device doesn't know, it was renamed elsewhere: the local file and its tab follow, and the two merge as
   * usual. False if there's no such note, so it was deleted.
   */
  private async follow(rel: string, emit: Emit): Promise<boolean> {
    const id = (await this.manifest(rel))?.docId;
    if (!id) return false;
    this.strangers ??= await this.findStrangers();
    const i = this.strangers.findIndex((x) => x.docId === id);
    if (i < 0) return false;
    const [{ path: to, title }] = this.strangers.splice(i, 1);
    const s = this.state;
    const dir = parent(to);
    const newDir = dir !== "" && (await this.isNewHere(dir));
    try {
      await this.fs.move(this.abs(rel), this.abs(to));
    } catch {
      return false;
    }
    if (!s.isSynced(to)) {
      if (newDir) s.setFolder(dir, true);
      else s.setNote(to, true);
      emit({ kind: "scope" });
    }
    s.files.delete(rel);
    s.notes.delete(rel);
    this.hashes.delete(rel);
    this.last.delete(rel);
    if (this.open.has(rel)) {
      this.open.set(to, this.open.get(rel));
      this.open.delete(rel);
      this.settling.add(to);
    }
    await this.dropEmpty(parent(rel));
    emit({ kind: "moved", from: rel, to, title: title || null, meta: !s.folders.has(dir) });
    return true;
  }

  private async findStrangers() {
    const out: { path: string; docId: string; title: string }[] = [];
    const dirs = [""];
    for (let d = dirs.pop(); d !== undefined; d = dirs.pop()) {
      for (const e of (await this.server.list(d).catch(orNull)) ?? []) {
        if (skipped(e.path) || hidden(e.path) || this.state.off.has(e.path)) continue;
        if (e.isDir) {
          dirs.push(e.path);
          continue;
        }
        if (!isNote(e.path) || this.state.files.has(e.path) || (await this.fs.kind(this.abs(e.path)))) continue;
        const got = await this.server.get(e.path).catch(orNull);
        const m = got && (await readStrataManifest(got.bytes).catch(() => null));
        if (m) out.push({ path: e.path, docId: m.docId ?? "", title: m.title });
      }
    }
    return out;
  }

  /**
   * Renames the local file at `rel` to the next free number ("Untitled 2"), free on the server too.
   * Notes go on showing their own title. Returns the new name.
   */
  private async stepAside(rel: string, emit: Emit): Promise<string> {
    const [path, ext] = splitExt(rel);
    const stem = nameOf(path);
    const title = (await this.manifest(rel))?.title ?? "";
    const base = shownTitle(stem, title) === stem ? stem : fileStem(title);
    const dir = path.slice(0, path.length - stem.length);
    let to: string;
    for (let n = 2; ; n++) {
      to = `${dir}${base} ${n}${ext}`;
      if (!(await this.fs.kind(this.abs(to))) && !(await this.server.stat(to))) break;
    }
    await this.fs.move(this.abs(rel), this.abs(to));
    this.hashes.delete(rel);
    emit({ kind: "moved", from: rel, to, title: null, meta: true });
    return to;
  }

  /**
   * A server folder this device has no say about yet: not chosen, not turned off, and no notes of its own
   * under that name (those never upload without being asked).
   */
  private async isNewHere(f: string) {
    if (this.state.folders.has(f) || this.state.off.has(f)) return false;
    const here = await this.fs.list(this.abs(f)).catch(() => []);
    return !here.some((e) => !hidden(e.name));
  }

  private status(path: string, status: FileStatus, emit: Emit) {
    const key = JSON.stringify(status);
    if (this.last.get(path) === key) return;
    this.last.set(path, key);
    emit({ kind: "status", path, status });
  }

  /**
   * Plans and carries out one file; `known`: what a listing just said is on the server. Failures that stop
   * the whole sweep (offline, signed out) are thrown; anything else marks this file and moves on.
   */
  private async syncOne(rel: string, known: { etag: string | null } | null, emit: Emit): Promise<void> {
    for (let i = 0; i <= RETRIES; i++) {
      try {
        const remote = known ? known.etag : ((await this.server.stat(rel))?.etag ?? null);
        known = null;
        const seen: Seen = { note: isNote(rel), base: this.state.files.get(rel), local: await this.localHash(rel), remote, open: this.open.has(rel) };
        if (seen.note && seen.base && seen.local !== null && remote === null && (await this.follow(rel, emit))) return;
        const action = plan(seen);
        if (WRITES.has(action) && !seen.open && (await this.o.elsewhere?.(rel))) throw new Defer();
        if (action !== "nothing" && action !== "forget") this.status(rel, { state: "syncing" }, emit);
        await this.execute(rel, action, seen, emit);
        if (action === "trashLocal" || action === "trashRemote" || action === "forget") {
          this.last.delete(rel);
          this.state.notes.delete(rel);
          // A folder emptied or renamed elsewhere doesn't linger (only an empty one goes).
          if (action === "trashLocal") await this.dropEmpty(parent(rel));
        } else this.status(rel, { state: "synced" }, emit);
        return;
      } catch (e) {
        if (e instanceof Retry) continue;
        if (failed(e, "offline", "auth")) throw e;
        this.status(rel, e instanceof Defer ? { state: "queued" } : { state: "error", message: messageOf(e) }, emit);
        return;
      }
    }
    this.status(rel, { state: "error", message: "the file kept changing on the server" }, emit);
  }

  private async execute(rel: string, action: Action, seen: Seen, emit: Emit) {
    const files = this.state.files;
    switch (action) {
      case "nothing":
        return;
      case "forget":
        files.delete(rel);
        return;
      case "upload": {
        const bytes = await this.fs.read(this.abs(rel));
        const etag = await this.put(rel, bytes, seen.remote === null ? null : { ifMatch: seen.remote });
        files.set(rel, { etag, hash: await sha256(bytes) });
        return;
      }
      case "download":
      case "resurrect": {
        if (seen.open) throw new Defer();
        const { bytes, etag } = await this.server.get(rel);
        const hash = await sha256(bytes);
        // Looked at again after the download: the note may have been opened, or a file saved at this
        // name, meanwhile. Either way the next sweep plans with what is there now.
        if ((await this.localHash(rel)) !== seen.local || this.open.has(rel)) throw new Defer();
        await this.writeLocal(rel, bytes, emit);
        files.set(rel, { etag, hash });
        return;
      }
      case "merge":
      case "mergeOpen":
        return this.merge(rel, emit);
      case "conflictCopy": {
        if (seen.open) throw new Defer();
        const local = await this.fs.read(this.abs(rel));
        const { bytes, etag } = await this.server.get(rel);
        return this.conflict(rel, local, bytes, etag, emit);
      }
      case "trashRemote":
        await this.server.rename(rel, `${SERVER_TRASH}/${date(this.now())}/${this.now()}/${rel}`).catch(orNull);
        files.delete(rel);
        return;
      case "trashLocal":
        await this.o.trashLocal(this.abs(rel));
        files.delete(rel);
        this.hashes.delete(rel);
        emit({ kind: "trashed", path: rel });
    }
  }

  private async merge(rel: string, emit: Emit) {
    const s = this.state;
    const localBytes = await this.fs.read(this.abs(rel));
    const local = await readStrata(localBytes);
    const got = await this.server.get(rel);
    const remote = await readStrata(got.bytes);
    let hash = await sha256(localBytes);
    let merged: { note: FileData; localChanged: boolean; remoteChanged: boolean };
    try {
      merged = mergeNotes(local, remote, this.now());
    } catch (e) {
      if (!(e instanceof DifferentDoc)) throw e;
      // Two notes that only share a name. Both stay, and both sync.
      const to = await this.stepAside(rel, emit);
      s.files.delete(rel);
      if (s.notes.has(rel)) s.notes.add(to);
      s.files.set(to, { etag: await this.put(to, localBytes, null), hash });
      this.status(to, { state: "synced" }, emit);
      throw new Retry(); // now the other one comes in (once the open tab has moved along, if there is one)
    }
    const out = await writeStrata(merged.note);
    if (merged.localChanged) {
      // Looked at again after the download: the user may have opened or saved the note meanwhile.
      if (this.open.has(rel)) {
        emit({ kind: "remote", path: rel, update: missingUpdate(this.open.get(rel), merged.note), device: latestDevice(remote) });
      } else {
        if ((await this.localHash(rel)) !== hash) throw new Retry();
        await this.writeLocal(rel, out, emit);
        hash = await sha256(out);
      }
    }
    const etag = merged.remoteChanged ? await this.put(rel, out, { ifMatch: got.etag }) : got.etag;
    // For an open note `hash` is still the file on disk; the tab's save after applying the update
    // changes it, and that save uploads a superset of what the server now holds.
    s.files.set(rel, { etag, hash });
  }

  /**
   * Keeps both: the local copy moves to a conflict name and uploads; the server's takes `rel`. Identical
   * bytes (two devices that already had the same file) just link up.
   */
  private async conflict(rel: string, local: Uint8Array, remote: Uint8Array, etag: string, emit: Emit) {
    const [lh, rh] = [await sha256(local), await sha256(remote)];
    const files = this.state.files;
    if (lh !== rh) {
      const copy = conflictName(rel, this.o.device, this.now());
      await this.fs.move(this.abs(rel), this.abs(copy));
      this.hashes.delete(rel);
      files.set(copy, { etag: await this.put(copy, local, null), hash: lh });
      await this.writeLocal(rel, remote, emit);
      emit({ kind: "conflict", path: rel, copy });
      this.status(copy, { state: "synced" }, emit);
    }
    files.set(rel, { etag, hash: rh });
  }

  private put = (rel: string, bytes: Uint8Array, cond: Cond) =>
    this.server.put(rel, bytes, cond).catch((e) => {
      throw failed(e, "precondition") ? new Retry() : e;
    });

  private async writeLocal(rel: string, bytes: Uint8Array, emit: Emit) {
    this.wrote.set(rel, this.now());
    await this.fs.write(this.abs(rel), bytes);
    this.hashes.delete(rel);
    // Opened while it was being written: the tab may hold the old version.
    if (isNote(rel) && this.open.has(rel)) await this.opened(rel, this.open.get(rel), emit);
  }

  private manifest = async (rel: string) => (isNote(rel) ? this.fs.read(this.abs(rel)).then(readStrataManifest).catch(() => null) : null);

  /** sha-256 of the local file, from cache while its size and time haven't changed; null if missing. */
  private async localHash(rel: string): Promise<string | null> {
    const st = await this.fs.stat(this.abs(rel));
    if (!st) return null;
    const stamp = `${st.size} ${st.modified}`;
    const had = this.hashes.get(rel);
    if (had?.stamp === stamp) return had.hash;
    const hash = await sha256(await this.fs.read(this.abs(rel)));
    this.hashes.set(rel, { stamp, hash });
    return hash;
  }

  /** Files directly inside each synced folder (subfolders sync by their own toggle). */
  private async listLocal() {
    const out: string[] = [];
    for (const f of this.state.folders)
      for (const e of await this.fs.list(this.abs(f)).catch(() => [])) {
        const rel = f ? `${f}/${e.name}` : e.name;
        if (!e.dir && !skipped(e.name) && this.state.isSynced(rel)) out.push(rel);
      }
    return out;
  }

  private async dropEmpty(dir: string) {
    if (dir && !(await this.fs.list(this.abs(dir)).catch(() => [null])).length) await this.fs.remove(this.abs(dir));
  }

  /** Deletes server-trash days older than 30 days. */
  private async purgeTrash() {
    const today = Math.floor(this.now() / DAY_MS);
    for (const e of (await this.server.list(SERVER_TRASH).catch(orNull)) ?? []) {
      const day = Date.parse(nameOf(e.path)) / DAY_MS;
      if (e.isDir && /^\d{4}-\d\d-\d\d$/.test(nameOf(e.path)) && today - day > TRASH_DAYS) await this.server.delete(e.path).catch(orNull);
    }
  }
}

/** For `.catch`: something not on the server is null; any other failure goes on. */
function orNull(e: unknown): null {
  if (failed(e, "notFound")) return null;
  throw e;
}
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function readKeys(b: Uint8Array): ShareKeys {
  const v = JSON.parse(new TextDecoder().decode(b));
  if (!v || typeof v !== "object" || Array.isArray(v) || !Object.values(v).every((l) => Array.isArray(l) && l.every((k) => typeof k?.pub === "string" && typeof k?.priv === "string")))
    throw new Error("unreadable share keys");
  return v;
}

/** Not a note or a file the user put there (folder colours and the like). */
const hidden = (path: string) => nameOf(path).startsWith(".");
/** Names sync leaves alone: the library bin, server trash, partial and temp files. */
function skipped(path: string) {
  const n = nameOf(path);
  return (
    n === ".trash" || n.startsWith(SERVER_TRASH) || n === KEYS_FILE || n.startsWith(".strata-sync-") || n.endsWith(".tmp") || n.endsWith(".strata-tmp") || path.startsWith(`${SERVER_TRASH}/`)
  );
}

/** `Work/Trip.pdf` -> [`Work/Trip`, `.pdf`]. */
function splitExt(rel: string): [string, string] {
  const name = rel.lastIndexOf("/") + 1;
  const i = rel.lastIndexOf(".");
  return i > name ? [rel.slice(0, i), rel.slice(i)] : [rel, ""];
}

const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** `Trip (conflict tablet 2026-12-09 14-32).pdf` (UTC), beside the original. */
export function conflictName(rel: string, device: string, ms: number) {
  const [stem, ext] = splitExt(rel);
  return `${stem} (conflict ${device} ${date(ms)} ${new Date(ms).toISOString().slice(11, 16).replace(":", "-")})${ext}`;
}
