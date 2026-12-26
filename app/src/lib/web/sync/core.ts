/**
 * The parts of `crates/strata-sync` that decide, ported line for line: what a provider must do
 * (provider.rs), what to do with one path (plan.rs) and what sync remembers (state.rs). The Rust
 * side is the original: change both, and both test tables, together.
 */

export interface RemoteEntry {
  path: string;
  /** Opaque version tag, passed back verbatim as `ifMatch`. */
  etag: string;
  isDir: boolean;
}

/** A write precondition: only over version `ifMatch`, or only if nothing is there yet (null). */
export type Cond = { ifMatch: string } | null;

export type FailKind = "offline" | "auth" | "precondition" | "notFound" | "server";
export class ProviderError extends Error {
  constructor(
    readonly kind: FailKind,
    message: string = {
      offline: "server unreachable",
      auth: "Your sign-in has ended. Sign in again.",
      precondition: "the file changed on the server",
      notFound: "not found on the server",
      server: "server error",
    }[kind],
    readonly status = 0,
  ) {
    super(message);
  }
}
export const failed = (e: unknown, ...kinds: FailKind[]) => e instanceof ProviderError && kinds.includes(e.kind);

/** Paths are `/`-separated and relative to the service's base folder; `""` is that folder. */
export interface SyncProvider {
  list(dir: string): Promise<RemoteEntry[]>;
  stat(path: string): Promise<RemoteEntry | null>;
  get(path: string): Promise<{ bytes: Uint8Array; etag: string }>;
  /** Writes if `cond` holds, creating missing parent folders; returns the new etag. */
  put(path: string, body: Uint8Array, cond: Cond): Promise<string>;
  mkdirAll(dir: string): Promise<void>;
  /** Moves without overwriting, creating the destination's parent folders. */
  rename(from: string, to: string): Promise<void>;
  delete(path: string): Promise<void>;
  account(): Promise<string>;
}

/** `a/b/c` -> `a/b`; empty at the top. */
export const parent = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));
export const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

// ---- plan.rs ----

/** Both sides as they were at the last successful sync of this path; `hash` is the local sha-256. */
export interface Base {
  etag: string;
  hash: string;
}
export interface Seen {
  /** Notes merge; everything else can only be copied. */
  note: boolean;
  base?: Base;
  /** The local file's hash, if it's there. */
  local: string | null;
  /** The server's etag, if the file is there. */
  remote: string | null;
  /** Open in a tab: the tab owns the local file. */
  open: boolean;
}
export type Action =
  | "nothing"
  | "upload"
  | "download"
  | "merge"
  | "mergeOpen"
  | "conflictCopy"
  | "trashRemote"
  | "trashLocal"
  | "resurrect"
  | "forget";

export const isNote = (path: string) => path.toLowerCase().endsWith(".strata");

export function plan(s: Seen): Action {
  const merge = s.open ? "mergeOpen" : "merge";
  const both = s.note ? merge : "conflictCopy";
  if (!s.base) {
    if (s.local === null) return s.remote === null ? "nothing" : "download";
    return s.remote === null ? "upload" : both;
  }
  const localChanged = s.local !== s.base.hash;
  const remoteChanged = s.remote !== s.base.etag;
  if (s.local !== null && s.remote !== null) {
    if (localChanged) return remoteChanged ? both : "upload";
    if (!remoteChanged) return "nothing";
    return s.note ? merge : "download";
  }
  if (s.remote !== null) return remoteChanged ? "resurrect" : "trashRemote"; // deleted here; an edit there wins
  if (s.local !== null) return localChanged || s.open ? "upload" : "trashLocal"; // deleted there; the same
  return "forget";
}

// ---- state.rs ----

/** Work that must reach the server, kept across restarts. */
export type QueuedOp = { op: "move"; from: string; to: string } | { op: "upload"; path: string };
const opPath = (q: QueuedOp) => (q.op === "move" ? q.from : q.path);

export class SyncState {
  /** Relative path -> both sides at the last sync. */
  files = new Map<string, Base>();
  queue: QueuedOp[] = [];
  /** Folders that sync, relative to the notes folder; `""` is the root (loose notes). */
  folders = new Set<string>();
  /** Files that sync although their folder doesn't. */
  notes = new Set<string>();
  /** Turned off here: never picked up again from the server, even when the folder syncs. */
  off = new Set<string>();
  /** Which sign-in `files` describes. */
  account = "";

  static parse(json: string): SyncState {
    const s = new SyncState();
    const o = JSON.parse(json);
    s.files = new Map(Object.entries(o.files ?? {}));
    s.queue = o.queue ?? [];
    for (const k of ["folders", "notes", "off"] as const) s[k] = new Set(o[k] ?? []);
    s.account = o.account ?? "";
    return s;
  }
  toJSON() {
    return {
      files: Object.fromEntries(this.files),
      queue: this.queue,
      folders: [...this.folders],
      notes: [...this.notes],
      off: [...this.off],
      account: this.account,
    };
  }

  /** A different account starts from scratch: "synced before and gone now" would otherwise read as deleted there. */
  useAccount(account: string) {
    if (this.account !== account) {
      this.files.clear();
      this.queue = [];
    }
    this.account = account;
  }

  /** Queues `op`; the latest op for a path replaces any earlier one. */
  enqueue(op: QueuedOp) {
    this.queue = this.queue.filter((q) => opPath(q) !== opPath(op));
    this.queue.push(op);
  }

  /** True when the file itself or its own folder syncs (toggles don't reach into subfolders). */
  isSynced(rel: string) {
    return !this.off.has(rel) && (this.notes.has(rel) || this.folders.has(parent(rel)));
  }

  /** Turning on compares both sides afresh, so changes made while it was off can't read as deletions. */
  setFolder(rel: string, on: boolean) {
    if (on) {
      if (!this.folders.has(rel)) for (const p of [...this.files.keys()]) if (parent(p) === rel) this.files.delete(p);
      this.folders.add(rel);
      this.off.delete(rel);
    } else {
      this.folders.delete(rel);
      this.off.add(rel);
    }
  }

  setNote(rel: string, on: boolean) {
    if (on) {
      if (!this.isSynced(rel)) this.files.delete(rel);
      this.off.delete(rel);
      if (!this.folders.has(parent(rel))) this.notes.add(rel);
    } else {
      this.notes.delete(rel);
      this.off.add(rel);
    }
  }

  /** A file or folder was renamed or moved here: its settings follow, and the server's copies do at the next sweep. */
  moved(from: string, to: string) {
    const newName = (p: string) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : null);
    const old = [...this.files.keys()].filter((p) => newName(p) !== null && this.isSynced(p));
    for (const k of ["folders", "notes", "off"] as const) this[k] = new Set([...this[k]].map((p) => newName(p) ?? p));
    const queue = this.queue;
    this.queue = [];
    for (const q of queue) {
      const op: QueuedOp = q.op === "move" ? { ...q, to: newName(q.to) ?? q.to } : { ...q, path: newName(q.path) ?? q.path };
      if (op.op !== "move" || op.from !== op.to) this.queue.push(op);
    }
    for (const p of old) this.enqueue({ op: "move", from: p, to: newName(p)! });
  }
}
