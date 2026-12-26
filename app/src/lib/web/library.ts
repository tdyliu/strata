/**
 * The note library in the web app: a port of `src-tauri/src/library.rs` onto `Fs`, with the same
 * folders, `.strata-folder.json` sidecars and `.trash` bin, so behaviour matches the native apps.
 */
import type { LibFolder, LibNote, Library, Trashed } from "../doc/io";
import { readStrata, readStrataEntry, readStrataManifest, writeStrata } from "./strata";
import { baseOf, join, parentOf, parts, type Fs } from "./fs";

const SIDECAR = ".strata-folder.json";
const TRASH = ".trash";
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const EXT = "strata";

interface NoteMeta {
  pinned?: boolean;
  tags?: string[];
}
interface Sidecar {
  color?: string;
  template?: string;
  notes?: Record<string, NoteMeta>;
}
interface TrashRecord {
  name: string;
  original: string;
  deleted: number;
  isDir: boolean;
  meta?: NoteMeta;
}

const hidden = (n: string) => n.startsWith(".");
const isNote = (p: string) => p.toLowerCase().endsWith(`.${EXT}`);
const stemOf = (p: string) => baseOf(p).replace(/\.strata$/i, "");
const emptyMeta = (m: NoteMeta) => !m.pinned && !m.tags?.length;

/** As `strata_format::file_stem`. */
export function fileStem(title: string): string {
  const clean = [...title].map((c) => (c < " " || c === "\x7f" || '<>:"/\\|?*'.includes(c) ? "-" : c)).join("");
  return clean.trim().replace(/\.+$/, "") || "Untitled";
}

/** As `strata_format::shown_title`. */
export function shownTitle(stem: string, title: string): string {
  if (!title.trim()) return stem;
  const base = fileStem(title);
  if (!stem.startsWith(base)) return stem;
  const rest = stem.slice(base.length);
  return rest === "" || /^ \d{1,3}$/.test(rest) ? title : stem;
}

/** A name typed by the user: no separators or reserved characters, not hidden. */
function cleanName(name: string): string {
  const c = [...name].map((ch) => (ch < " " || '<>:"/\\|?*'.includes(ch) ? "-" : ch)).join("");
  const out = c.trim().replace(/\.+$/, "").replace(/^\.+/, "").trim();
  if (!out) throw new Error("a name is needed");
  return out;
}

export class WebLibrary {
  constructor(
    private fs: Fs,
    readonly root = "/Strata",
    private now = () => Date.now(),
  ) {}

  /** Resolves `path` and refuses anything outside the root (or the root itself, unless allowed). */
  private inside(path: string, allowRoot: boolean): string {
    const p = join(path);
    const r = join(this.root);
    if (p !== r && !p.startsWith(r + "/")) throw new Error("not in the notes folder");
    const rel = parts(p).slice(parts(r).length);
    if (rel.some(hidden)) throw new Error("not in the notes folder");
    if (!rel.length && !allowRoot) throw new Error("the notes folder itself can't be changed");
    return p;
  }

  async folderIn(path: string): Promise<string | null> {
    try {
      const p = this.inside(path, true);
      return (await this.fs.kind(p)) === "dir" ? p : null;
    } catch {
      return null;
    }
  }

  private async freePath(dir: string, stem: string, ext: string | null): Promise<string> {
    for (let n = 1; ; n++) {
      const base = n === 1 ? stem : `${stem} ${n}`;
      const p = join(dir, ext ? `${base}.${ext}` : base);
      if (!(await this.fs.kind(p))) return p;
    }
  }

  private async sidecar(dir: string): Promise<Sidecar> {
    try {
      return JSON.parse(new TextDecoder().decode(await this.fs.read(join(dir, SIDECAR))));
    } catch {
      return {};
    }
  }
  private async putSidecar(dir: string, sc: Sidecar) {
    if (!sc.color && !sc.template && !Object.keys(sc.notes ?? {}).length) return this.fs.remove(join(dir, SIDECAR));
    await this.fs.write(join(dir, SIDECAR), new TextEncoder().encode(JSON.stringify(sc, null, 2)));
  }
  private async takeMeta(p: string): Promise<NoteMeta> {
    const dir = parentOf(p);
    const sc = await this.sidecar(dir);
    const m = sc.notes?.[baseOf(p)] ?? {};
    if (!emptyMeta(m)) {
      delete sc.notes![baseOf(p)];
      await this.putSidecar(dir, sc);
    }
    return m;
  }
  private async putMeta(p: string, m: NoteMeta) {
    if (emptyMeta(m)) return;
    const sc = await this.sidecar(parentOf(p));
    sc.notes = { ...sc.notes, [baseOf(p)]: m };
    await this.putSidecar(parentOf(p), sc);
  }

  /** Sync renamed a note: its pin and tags follow (as `moved_by_sync` in library.rs). */
  async movedBySync(from: string, to: string) {
    await this.putMeta(this.inside(to, false), await this.takeMeta(this.inside(from, false)));
  }

  /** Every folder and note under the root. Also empties the bin of anything older than 30 days. */
  async scan(): Promise<Library> {
    await this.fs.mkdir(this.root);
    await this.purgeExpired().catch(() => {});
    const lib: Library = { root: join(this.root), folders: [], notes: [] };
    await this.walk(join(this.root), lib);
    return lib;
  }

  private async walk(dir: string, lib: Library) {
    const sc = await this.sidecar(dir);
    const entries = (await this.fs.list(dir)).filter((e) => !hidden(e.name)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const p = join(dir, e.name);
      if (e.dir) {
        const s = await this.sidecar(p);
        lib.folders.push({ path: p, parent: dir, name: e.name, color: s.color ?? null, template: s.template ?? null } satisfies LibFolder);
        await this.walk(p, lib);
      } else if (isNote(p)) {
        const meta = sc.notes?.[e.name] ?? {};
        const note: LibNote = { path: p, folder: dir, name: e.name, title: stemOf(p), modified: e.modified, created: e.modified, pages: 0, thumb: null, error: null, ...meta };
        try {
          const m = await readStrataManifest(await this.fs.read(p));
          note.title = shownTitle(note.title, m.title);
          note.pages = m.pages.length;
          note.thumb = (m.pages[0] && m.thumbnails[m.pages[0]]) || null;
        } catch (err) {
          note.error = err instanceof Error ? err.message : String(err);
        }
        lib.notes.push(note);
      }
    }
  }

  /** One stored entry of a note (a thumbnail). */
  async entry(path: string, name: string): Promise<Uint8Array> {
    const b = await readStrataEntry(await this.fs.read(this.inside(path, false)), name);
    if (!b) throw new Error("no such entry");
    return b;
  }

  async mkdir(parent: string, name: string): Promise<string> {
    const p = await this.freePath(this.inside(parent, true), cleanName(name), null);
    await this.fs.mkdir(p);
    return p;
  }

  /** Renames a note (keeping .strata) or a folder. Returns the new path. */
  async rename(path: string, name: string): Promise<string> {
    const p = this.inside(path, false);
    const stem = cleanName(name);
    const note = isNote(p);
    const wanted = join(parentOf(p), note ? `${stem}.${EXT}` : stem);
    if (wanted === p) {
      if (note) await this.setTitle(p, name.trim());
      return p;
    }
    const to = (await this.fs.kind(wanted)) ? await this.freePath(parentOf(p), stem, note ? EXT : null) : wanted;
    const meta = note ? await this.takeMeta(p) : {};
    await this.fs.move(p, to);
    await this.putMeta(to, meta);
    if (note) await this.setTitle(to, name.trim()).catch(() => {});
    return to;
  }

  private async setTitle(p: string, title: string) {
    const d = await readStrata(await this.fs.read(p));
    if (d.manifest.title === title) return;
    d.manifest.title = title;
    d.manifest.modified = this.now();
    await this.fs.write(p, await writeStrata(d));
  }

  /** The name to number from when a note's own file name is taken: its title's, not "Trip 2 2". */
  private async ownStem(p: string): Promise<string> {
    const stem = stemOf(p);
    const title = await this.fs.read(p).then(readStrataManifest).then((m) => m.title, () => "");
    return shownTitle(stem, title) === stem ? stem : fileStem(title);
  }

  /** Moves notes and folders into `dest`. Returns [old, new] pairs, so open tabs can follow. */
  async move(paths: string[], dest: string): Promise<[string, string][]> {
    const d = this.inside(dest, true);
    const moved: [string, string][] = [];
    for (const path of paths) {
      const p = this.inside(path, false);
      if (d === p || d.startsWith(p + "/")) throw new Error("a folder can't go inside itself");
      if (parentOf(p) === d) continue;
      const note = isNote(p);
      const to = await this.freePath(d, note ? await this.ownStem(p) : baseOf(p), note ? EXT : null);
      const meta = note ? await this.takeMeta(p) : {};
      await this.fs.move(p, to);
      await this.putMeta(to, meta);
      moved.push([p, to]);
    }
    return moved;
  }

  async setNote(path: string, patch: { pinned?: boolean; tags?: string[] }) {
    const p = this.inside(path, false);
    const sc = await this.sidecar(parentOf(p));
    const m: NoteMeta = { ...sc.notes?.[baseOf(p)] };
    if (patch.pinned !== undefined) m.pinned = patch.pinned || undefined;
    if (patch.tags) {
      const t = patch.tags.map((x) => x.trim()).filter(Boolean);
      m.tags = t.filter((x, i) => x !== t[i - 1]);
      if (!m.tags.length) delete m.tags;
    }
    sc.notes = { ...sc.notes };
    if (emptyMeta(m)) delete sc.notes[baseOf(p)];
    else sc.notes[baseOf(p)] = m;
    await this.putSidecar(parentOf(p), sc);
  }

  private async folderSidecar(path: string, edit: (s: Sidecar) => void) {
    const p = this.inside(path, false);
    if ((await this.fs.kind(p)) !== "dir") throw new Error("not a folder");
    const sc = await this.sidecar(p);
    edit(sc);
    await this.putSidecar(p, sc);
  }
  setColor = (path: string, color: string | null) => this.folderSidecar(path, (s) => (color ? (s.color = color) : delete s.color));
  setTemplate = (path: string, t: string | null) => this.folderSidecar(path, (s) => (t ? (s.template = t) : delete s.template));

  private get trashDir() {
    return join(this.root, TRASH);
  }

  async trash(paths: string[]) {
    await this.fs.mkdir(this.trashDir);
    for (const path of paths) {
      const p = this.inside(path, false);
      const id = `${this.now()}-${Math.floor(Math.random() * 0xffffffff).toString(16)}`;
      const isDir = (await this.fs.kind(p)) === "dir";
      const rec: TrashRecord = {
        name: baseOf(p),
        original: parts(p).slice(parts(this.root).length).join("/"),
        deleted: this.now(),
        isDir,
        meta: isDir ? {} : await this.takeMeta(p),
      };
      await this.fs.move(p, join(this.trashDir, id, rec.name));
      await this.fs.write(join(this.trashDir, `${id}.json`), new TextEncoder().encode(JSON.stringify(rec)));
    }
  }

  async bin(): Promise<Trashed[]> {
    await this.fs.mkdir(this.trashDir);
    const out: Trashed[] = [];
    for (const e of await this.fs.list(this.trashDir)) {
      if (e.dir || !e.name.endsWith(".json")) continue;
      try {
        const r: TrashRecord = JSON.parse(new TextDecoder().decode(await this.fs.read(join(this.trashDir, e.name))));
        out.push({ id: e.name.slice(0, -5), name: r.name, original: r.original, deleted: r.deleted, isDir: r.isDir });
      } catch {
        /* unreadable record: skip, like the native side */
      }
    }
    return out.sort((a, b) => b.deleted - a.deleted);
  }

  private slot(id: string) {
    if (!id || /[/\\.]/.test(id)) throw new Error("bad bin id");
    return { slot: join(this.trashDir, id), json: join(this.trashDir, `${id}.json`) };
  }

  /** Puts items back where they were (recreating missing folders). Returns the restored paths. */
  async restore(ids: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const id of ids) {
      const { slot, json } = this.slot(id);
      const rec: TrashRecord = JSON.parse(new TextDecoder().decode(await this.fs.read(json)));
      const original = this.inside(join(this.root, ...rec.original.split("/")), false);
      const from = join(slot, rec.name);
      const to = (await this.fs.kind(original))
        ? await this.freePath(parentOf(original), rec.isDir ? rec.name : await this.ownStem(from), rec.isDir ? null : EXT)
        : original;
      await this.fs.move(from, to);
      if (!rec.isDir) await this.putMeta(to, rec.meta ?? {});
      await this.fs.remove(slot);
      await this.fs.remove(json);
      out.push(to);
    }
    return out;
  }

  async purge(ids: string[]) {
    for (const id of ids) {
      const { slot, json } = this.slot(id);
      await this.fs.remove(slot);
      await this.fs.remove(json);
    }
  }

  private async purgeExpired() {
    const cutoff = this.now() - KEEP_MS;
    await this.purge((await this.bin()).filter((r) => r.deleted < cutoff).map((r) => r.id));
  }

  /** A path for a new note; with `replace`, a note already named `title` goes to the bin and its name is reused. */
  async newNotePath(title: string, folder: string | null, replace: boolean): Promise<string> {
    const dir = (folder && (await this.folderIn(folder))) || join(this.root);
    await this.fs.mkdir(dir);
    const first = join(dir, `${fileStem(title)}.${EXT}`);
    if (replace && (await this.fs.kind(first)) === "file") {
      await this.trash([first]);
      return first;
    }
    return this.freePath(dir, fileStem(title), EXT);
  }
}
