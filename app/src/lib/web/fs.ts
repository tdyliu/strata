/**
 * The web app's file system: paths like "/Strata/Trip.strata". The browser's Origin Private File
 * System (OPFS) in the app, a Map in tests. Only what the library and saving need.
 */

export interface Entry {
  name: string;
  dir: boolean;
  /** Unix ms of the last write (files); 0 for folders. */
  modified: number;
}

export interface Fs {
  /** A file's bytes; throws if there's no such file. */
  read(path: string): Promise<Uint8Array>;
  /** Writes a whole file, creating its folders. Replaces it in one step: never half written. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** A folder's entries; throws if there's no such folder. */
  list(dir: string): Promise<Entry[]>;
  kind(path: string): Promise<"file" | "dir" | null>;
  /** A file's size and last write (unix ms); null if there's no such file. */
  stat(path: string): Promise<{ size: number; modified: number } | null>;
  /** Creates a folder and its parents. */
  mkdir(path: string): Promise<void>;
  /** Removes a file or a whole folder; nothing if it's already gone. */
  remove(path: string): Promise<void>;
  /** Moves a file or folder; `to` must not exist. */
  move(from: string, to: string): Promise<void>;
}

export const parts = (p: string) => p.split("/").filter(Boolean);
export const join = (...p: string[]) => "/" + p.flatMap(parts).join("/");
export const parentOf = (p: string) => join(...parts(p).slice(0, -1));
export const baseOf = (p: string) => parts(p).at(-1) ?? "";

/** In memory, for tests. */
export class MemFs implements Fs {
  files = new Map<string, { bytes: Uint8Array; modified: number }>();
  dirs = new Set<string>(["/"]);
  now = () => Date.now();

  async read(p: string) {
    const f = this.files.get(join(p));
    if (!f) throw new Error(`not found: ${p}`);
    return f.bytes;
  }
  async write(p: string, bytes: Uint8Array) {
    await this.mkdir(parentOf(p));
    if (this.dirs.has(join(p))) throw new Error(`is a folder: ${p}`);
    this.files.set(join(p), { bytes: bytes.slice(), modified: this.now() });
  }
  async list(d: string) {
    const dir = join(d);
    if (!this.dirs.has(dir)) throw new Error(`not found: ${d}`);
    const under = (p: string) => parentOf(p) === dir && p !== "/";
    return [
      ...[...this.dirs].filter(under).map((p) => ({ name: baseOf(p), dir: true, modified: 0 })),
      ...[...this.files].filter(([p]) => under(p)).map(([p, f]) => ({ name: baseOf(p), dir: false, modified: f.modified })),
    ];
  }
  async kind(p: string) {
    return this.files.has(join(p)) ? "file" : this.dirs.has(join(p)) ? "dir" : null;
  }
  async stat(p: string) {
    const f = this.files.get(join(p));
    return f ? { size: f.bytes.length, modified: f.modified } : null;
  }
  async mkdir(p: string) {
    const segs = parts(p);
    for (let i = 1; i <= segs.length; i++) {
      const d = join(...segs.slice(0, i));
      if (this.files.has(d)) throw new Error(`is a file: ${d}`);
      this.dirs.add(d);
    }
  }
  async remove(p: string) {
    const at = join(p);
    const inside = (x: string) => x === at || x.startsWith(at + "/");
    for (const k of [...this.files.keys()]) if (inside(k)) this.files.delete(k);
    for (const k of [...this.dirs]) if (inside(k) && k !== "/") this.dirs.delete(k);
  }
  async move(from: string, to: string) {
    const a = join(from), b = join(to);
    if (await this.kind(b)) throw new Error(`already exists: ${to}`);
    if (b.startsWith(a + "/")) throw new Error("a folder can't go inside itself");
    await this.mkdir(parentOf(b));
    const swap = (x: string) => (x === a ? b : x.startsWith(a + "/") ? b + x.slice(a.length) : x);
    this.files = new Map([...this.files].map(([k, v]) => [swap(k), v]));
    this.dirs = new Set([...this.dirs].map(swap));
  }
}

/** The browser's private file system. Needs a secure page (https or localhost). */
export class OpfsFs implements Fs {
  private root = navigator.storage.getDirectory();

  private async dir(p: string, create = false): Promise<FileSystemDirectoryHandle> {
    let d = await this.root;
    for (const s of parts(p)) d = await d.getDirectoryHandle(s, { create });
    return d;
  }
  private async file(p: string, create = false): Promise<FileSystemFileHandle> {
    return (await this.dir(parentOf(p), create)).getFileHandle(baseOf(p), { create });
  }

  async read(p: string) {
    return new Uint8Array(await (await (await this.file(p)).getFile()).arrayBuffer());
  }
  async write(p: string, bytes: Uint8Array) {
    const h = await this.file(p, true);
    if ("createWritable" in h) {
      // Writes to a hidden copy and swaps it in on close, so a crash never leaves half a file.
      const w = await h.createWritable();
      await w.write(bytes as BufferSource);
      await w.close();
    } else await writeInWorker(parts(p), bytes); // Safari before createWritable
  }
  async list(d: string) {
    const out: Entry[] = [];
    for await (const h of (await this.dir(d)).values()) {
      out.push({ name: h.name, dir: h.kind === "directory", modified: h.kind === "file" ? (await (h as FileSystemFileHandle).getFile()).lastModified : 0 });
    }
    return out;
  }
  async kind(p: string) {
    if (!parts(p).length) return "dir";
    try {
      const d = await this.dir(parentOf(p));
      for await (const h of d.values()) if (h.name === baseOf(p)) return h.kind === "directory" ? "dir" : "file";
    } catch {
      /* parent missing */
    }
    return null;
  }
  async stat(p: string) {
    try {
      const f = await (await this.file(p)).getFile();
      return { size: f.size, modified: f.lastModified };
    } catch (e) {
      if (["NotFoundError", "TypeMismatchError"].includes((e as DOMException).name)) return null;
      throw e;
    }
  }
  async mkdir(p: string) {
    await this.dir(p, true);
  }
  async remove(p: string) {
    try {
      await (await this.dir(parentOf(p))).removeEntry(baseOf(p), { recursive: true });
    } catch (e) {
      if ((e as DOMException).name !== "NotFoundError") throw e;
    }
  }
  /** Copy, then delete: works for files and folders in every browser with OPFS. */
  async move(from: string, to: string) {
    if (await this.kind(to)) throw new Error(`already exists: ${to}`);
    if (join(to).startsWith(join(from) + "/")) throw new Error("a folder can't go inside itself");
    const copy = async (a: string, b: string) => {
      if ((await this.kind(a)) === "file") return this.write(b, await this.read(a));
      await this.mkdir(b);
      for (const e of await this.list(a)) await copy(join(a, e.name), join(b, e.name));
    };
    await copy(from, to);
    await this.remove(from);
  }
}

/** Safari without `createWritable`: a worker's sync handle writes the file (truncate, then write). */
let worker: Worker | null = null;
let nextId = 0;
const waiting = new Map<number, (err: string | null) => void>();
function writeInWorker(path: string[], bytes: Uint8Array): Promise<void> {
  if (!worker) {
    const src = `onmessage = async (e) => {
      const { id, path, bytes } = e.data;
      try {
        let d = await navigator.storage.getDirectory();
        for (const s of path.slice(0, -1)) d = await d.getDirectoryHandle(s, { create: true });
        const h = await (await d.getFileHandle(path.at(-1), { create: true })).createSyncAccessHandle();
        h.truncate(0); h.write(bytes, { at: 0 }); h.flush(); h.close();
        postMessage({ id, err: null });
      } catch (x) { postMessage({ id, err: String(x) }); }
    };`;
    worker = new Worker(URL.createObjectURL(new Blob([src], { type: "text/javascript" })));
    worker.onmessage = (e) => {
      waiting.get(e.data.id)?.(e.data.err);
      waiting.delete(e.data.id);
    };
  }
  const id = nextId++;
  return new Promise((ok, fail) => {
    waiting.set(id, (err) => (err ? fail(new Error(err)) : ok()));
    worker!.postMessage({ id, path, bytes });
  });
}
