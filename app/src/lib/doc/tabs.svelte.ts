import { IMPORT_EXTS, importTitle, importerFor, importerForBytes, type Importer } from "../import/registry";
import "../import/builtins";
import { canReplace, isDefaultTitle, shownTitle } from "./names";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { referencedAssets } from "../items/intake";
import type { View } from "../ink/camera";
import type * as Y from "yjs";
import { LOAD, NoteDoc, noteAssets, type PageExport } from "./note";
import { loadAsset, putAsset } from "../brush/assets";
import * as io from "./io";
import { deviceLabel, nextIdentity, type Revision, type ShareKey } from "./manifest";
import { RemoteInbox } from "./remote";
import { copySource } from "./revisions";
import { pageThumb } from "./thumbs";
import { DEFAULT_SETUP } from "./paper";
import { pdfToNote } from "../pdf/import";
import { PdfPasswordError } from "../pdf/pdfjs";
import { addSource, rememberPassword } from "../pdf/bg";
import { sha256 } from "../brush/assets";
import type { Ask } from "../components/AskDialog.svelte";
import type { PdfMode } from "../export/pdf";
import { pageFileNames, type Exporter } from "../export/registry";

/** A PDF save choice from the mode chooser. */
export interface PdfChoice {
  mode: PdfMode;
  dpi: 150 | 300 | 600;
}
export const PASSWORD_NOTICE = "Saved without the password. Strata can't write password-protected PDFs yet.";

import { version as APP_VERSION } from "../../../package.json";
import { places } from "./places";
const AUTOSAVE_MS = 2000;
const AUTOSAVE_MAX_MS = 30_000;
/**
 * Autosave runs once writing pauses for 2 s, and no sooner after the last save than this: notes that are
 * slow to write save less often, so saving takes at most about 5% of the time (a 100 ms write can save
 * every 2 s, a 1.5 s write every 30 s). It paces itself on each device.
 */
export const autosaveDelay = (writeMs: number) => Math.min(AUTOSAVE_MAX_MS, Math.max(AUTOSAVE_MS, writeMs * 20));
/**
 * Lets waiting pen input and a frame through, and then a stroke being drawn finish (5 s at most), so
 * the heavy steps of a save never land under the pen.
 */
export async function calm(busy: () => boolean, max = 5000) {
  const until = performance.now() + max;
  do await new Promise((r) => setTimeout(r, 0));
  while (busy() && performance.now() < until && (await new Promise((r) => setTimeout(r, 50)), true));
}
/** A revision marker at most this often during autosave; explicit saves always add one. */
const SNAPSHOT_EVERY_MS = 5 * 60_000;
const RECENT_KEY = "strata.recent";
const RECENT_MAX = 12;
/** The autosave choice last made, used for new tabs. */
const AUTOSAVE_KEY = "strata.autosave";
/** Paths of the tabs open at the end of the last session, for the "resume" start option. */
const SESSION_KEY = "strata.session";
const FILTERS = [{ name: "Strata note", extensions: ["strata"] }];
/** Built when the picker opens, so importers registered later (plugins) are offered too. */
const openFilters = () => [{ name: "Notes, PDFs and other apps' notes", extensions: IMPORT_EXTS() }, ...FILTERS, { name: "PDF", extensions: ["pdf"] }];

/** The browser's file picker (web app). Resolves with nothing if it's dismissed. */
function pickFiles(exts: string[]): Promise<File[]> {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement("input"), { type: "file", multiple: true, accept: exts.map((e) => `.${e}`).join(",") });
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.oncancel = () => resolve([]);
    input.click();
  });
}

/** A PDF by name, or (for content URIs, which have none) by its first bytes. */
export function isPdf(path: string, head?: Uint8Array): boolean {
  if (/\.pdf$/i.test(path)) return true;
  return !!head && head.length >= 5 && new TextDecoder().decode(head.subarray(0, 5)) === "%PDF-";
}

export interface Tab {
  id: string;
  /** "pdf": opened from a PDF, and saved back to it. */
  kind: "note" | "pdf";
  doc: NoteDoc;
  title: string;
  /** The user's file, or null while untitled. */
  path: string | null;
  /** Library folder an untitled note will be saved into (the notes folder when null). */
  folder: string | null;
  /** Autosave copy for untitled notes, deleted once the note is saved or closed. */
  recovery: string | null;
  /** Edits not yet in the user's file. */
  dirty: boolean;
  /** Write to the user's file 2 s after each edit. Untitled notes always keep a recovery copy. */
  autosave: boolean;
  /** A write is in flight. */
  saving: boolean;
  /** Last view of this tab; null until first shown, so the engine fits the page. */
  view: View | null;
  /** Entries carried through from the opened file (snapshots, later assets and thumbs). */
  files: Map<string, Uint8Array>;
  /** Bumped per edit; a save clears `dirty` only if nothing changed while it ran. */
  rev: number;
  lastSnapshot: number;
  timer: number;
  /** How long the last write took, ms: sets the autosave pace. */
  writeMs: number;
  /** When the last write finished (performance.now()). */
  savedAt: number;
  error: string;
  /** A one-time note for the save-status menu (how a file opened or saved). */
  notice: string;
  /** Opened with a password: the first save says it isn't kept. */
  wasLocked: boolean;
  /** Redaction answered "Save anyway" (true), or Cancel, which pauses autosave ("hold"). */
  redact: false | true | "hold";
  /** Identity across devices ("" until first written). */
  docId: string;
  /** Who made each revision marker in `files`' snapshots. */
  revisions: Revision[];
  /** Collaboration keys, once the note is live (the app keeps them; see `ShareKey`). */
  shareKeys: ShareKey[];
  /** Someone else's shared note: never autosaved, closes without asking. */
  guest: boolean;
  /** Another device's ink arrived since the last write: the next write marks a revision for it. */
  mergedFrom: string | null;
}

export type CloseChoice = "save" | "discard" | "cancel";

export class Tabs {
  /** Settings > Storage: a new note whose name is taken replaces the old one (to the Bin), or takes a free name. */
  sameName: "rename" | "replace" = "rename";
  /** What a plain "New note" makes (the library setting). */
  newKind: "pages" | "canvas" = $state("pages");

  /** Replace only when no other open tab holds a note by that name: never bin a file someone has open. */
  private mayReplace(tab: Tab): boolean {
    if (this.sameName !== "replace" || isDefaultTitle(tab.title)) return false;
    return canReplace(tab.title, this.list.flatMap((t) => (t !== tab && t.path ? [t.path] : [])));
  }

  list: Tab[] = $state([]);
  activeId = $state("");
  recent: string[] = $state(loadRecent());
  /** Set while the close dialog is open; the dialog calls `resolve` with the user's choice. */
  confirming: { tab: Tab; resolve: (c: CloseChoice) => void } | null = $state(null);
  /** Set while a PDF's password is asked for; null resolves as Cancel. */
  passwordAsk: { name: string; wrong: boolean; resolve: (pw: string | null) => void } | null = $state(null);
  /** The save-status menu asks for the Export sheet. */
  exportAsk = $state(false);
  /** A question for the AskDialog (the redaction warning). */
  ask: Ask | null = $state(null);
  /** Set while the PDF save mode is chosen; null resolves as Cancel. */
  pdfAsk: { mode: PdfMode; resolve: (c: PdfChoice | null) => void } | null = $state(null);
  /** Called when the active tab changes, so the engine can show it and the old tab keep its view. */
  onActivate: (next: Tab, prev: Tab | undefined) => void = () => {};
  /** A tab opened (collaboration joins its room if it is shared). */
  onOpened: (tab: Tab) => void = () => {};
  /** A tab is closing (collaboration leaves its room). */
  onClosed: (tab: Tab) => void = () => {};
  /** Called when the last tab closes (the page shows the library). */
  onEmpty: () => void = () => {};

  get active(): Tab | undefined {
    return this.list.find((t) => t.id === this.activeId);
  }

  private blank(): Omit<Tab, "doc"> {
    return {
      id: crypto.randomUUID(),
      kind: "note",
      title: "Untitled",
      path: null,
      folder: null,
      recovery: null,
      dirty: false,
      autosave: localStorage.getItem(AUTOSAVE_KEY) !== "off",
      saving: false,
      view: null,
      files: new Map(),
      rev: 0,
      lastSnapshot: 0,
      timer: 0,
      writeMs: 0,
      savedAt: 0,
      error: "",
      notice: "",
      wasLocked: false,
      redact: false,
      docId: "",
      revisions: [],
      shareKeys: [],
      guest: false,
      mergedFrom: null,
    };
  }

  /** True while the pen is on the active note (set by the page); remote ink waits for pen-up. */
  busy: () => boolean = () => false;
  private inbox = new RemoteInbox((path, update, device) => this.applyRemote(path, update, device), () => this.busy());

  /** Another device's ink for an open note (from sync). */
  onRemote(path: string, update: Uint8Array, device: string) {
    this.inbox.receive(path, update, device);
  }

  /** Call on pen-up. */
  flushRemote() {
    this.inbox.flush();
  }

  private applyRemote(path: string, update: Uint8Array, device: string) {
    const tab = this.list.find((t) => t.path === path && t.kind === "note");
    if (!tab) return;
    tab.doc.applyRemote(update); // dirties the tab, so autosave writes the merge
    tab.mergedFrom = device;
  }

  /** A shared note opened as a guest. */
  openGuest(doc: NoteDoc, title: string): Tab {
    return this.add(doc, { title, guest: true, autosave: false });
  }

  /** Swaps a tab's note (a guest's copy replaced by a member's), keeping the tab. */
  replaceDoc(tab: Tab, doc: NoteDoc) {
    const old = tab.doc;
    tab.doc = doc;
    this.watch(tab, doc);
    if (this.activeId === tab.id) this.onActivate(tab, tab);
    old.destroy();
  }

  private add(doc: NoteDoc, init: Partial<Tab>): Tab {
    const raw: Tab = { ...this.blank(), doc, ...init };
    // Brush images the note carries, for the renderer.
    for (const [name, png] of raw.files) {
      const sha = /^assets\/([0-9a-f]{64})\.png$/.exec(name)?.[1];
      if (sha) void putAsset(sha, png); // verified against its name before the renderer sees it
    }
    this.list.push(raw);
    const tab = this.list.at(-1)!; // the reactive proxy
    this.unsource.set(tab.id, addSource(() => tab.files));
    this.watch(tab, doc);
    this.activate(tab.id);
    this.persist();
    if (tab.path) void io.syncSetOpen(tab.path, true, tab.kind === "note" ? doc.stateVector() : undefined);
    this.onOpened(tab);
    return tab;
  }

  private watch(tab: Tab, doc: NoteDoc) {
    doc.ydoc.on("update", (_u: Uint8Array, origin: unknown) => {
      if (origin !== LOAD && tab.doc === doc) this.touch(tab);
    });
  }

  /** The tab has something to save. */
  private touch(tab: Tab) {
    tab.dirty = true;
    tab.rev++;
    // Waits for a pause in writing, and for the note's pace since its last save.
    if (io.canSave) {
      clearTimeout(tab.timer);
      const wait = Math.max(AUTOSAVE_MS, tab.savedAt + autosaveDelay(tab.writeMs) - performance.now());
      tab.timer = window.setTimeout(() => ((tab.timer = 0), this.autosave(tab)), wait);
    }
  }

  /** A tab became a separate note (Save as): it leaves the old one's live session. */
  onNewIdentity: (tab: Tab) => void = () => {};

  /** Remembers which files are open, for resuming next launch. */
  private persist() {
    localStorage.setItem(SESSION_KEY, JSON.stringify(this.list.flatMap((t) => (t.path ? [t.path] : []))));
  }

  lastSession(): string[] {
    try {
      const v = JSON.parse(localStorage.getItem(SESSION_KEY) ?? "[]");
      return Array.isArray(v) ? v.filter((p) => typeof p === "string") : [];
    } catch {
      return [];
    }
  }

  /** Follows renames and moves made in the library, including notes inside a moved folder. `title` is a
   *  renamed note's new title, which its file name may not match exactly. */
  retarget(pairs: [string, string][], title?: string) {
    for (const t of this.list) {
      if (!t.path) continue;
      const to = io.remapPath(t.path, pairs);
      if (title && t.kind === "note" && to === pairs[0][1]) t.title = title;
      if (to === t.path) continue;
      void io.syncSetOpen(t.path, false);
      void io.syncSetOpen(to, true, t.kind === "note" ? t.doc.stateVector() : undefined);
      t.path = to;
      t.title = t.kind === "note" ? shownTitle(io.titleFromPath(to), t.title) : io.titleFromPath(to);
    }
    this.recent = this.recent.map((r) => io.remapPath(r, pairs));
    places().remap((p) => io.remapPath(p, pairs));
    localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
    // Before anything opens (the notes folder moved at launch) the saved session follows too.
    if (this.list.length) this.persist();
    else localStorage.setItem(SESSION_KEY, JSON.stringify(this.lastSession().map((p) => io.remapPath(p, pairs))));
  }

  /** Closes, without saving, tabs whose files (or folders) went to the bin. */
  closeDeleted(paths: string[]) {
    const gone = (p: string | null) => !!p && paths.some((d) => p === d || p.startsWith(d + "\\") || p.startsWith(d + "/"));
    for (const t of this.list.filter((t) => gone(t.path))) this.drop(t);
    this.recent = this.recent.filter((r) => !gone(r));
    localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
  }

  activate(id: string) {
    const prev = this.active;
    const next = this.list.find((t) => t.id === id);
    if (!next || prev === next) return;
    this.activeId = id;
    this.onActivate(next, prev);
  }

  newNote(folder: string | null = null, kind: "pages" | "canvas" = this.newKind): Tab {
    const template = this.templateFor(folder);
    return this.add(NoteDoc.create(kind === "canvas" ? { template, paper: "infinite" } : { template }), { folder });
  }

  /** Opens files as tabs; a file that is already open just comes to the front. */
  async openPaths(paths: string[]) {
    for (const path of paths) {
      const open = this.list.find((t) => t.path === path);
      if (open) {
        this.activate(open.id);
        continue;
      }
      const importer = importerFor(path);
      if (importer) {
        await this.importFile(path, importer);
        continue;
      }
      try {
        const bytes = isPdf(path) || path.startsWith("content:") ? await io.readBytes(path) : null;
        if (bytes && isPdf(path, bytes)) {
          await this.openPdf(path, bytes);
          continue;
        }
        const sniffed = bytes && path.startsWith("content:") ? await importerForBytes(bytes) : null;
        if (bytes && sniffed) {
          await this.importFile(path, sniffed, bytes);
          continue;
        }
        const f = await io.readNote(path);
        const title = path.startsWith("content:") && f.manifest.title ? f.manifest.title : shownTitle(io.titleFromPath(path), f.manifest.title);
        const doc = NoteDoc.load(f.doc);
        const shed = await this.shedKeys(doc, f.manifest);
        const tab = this.add(doc, { path, title, files: f.files, ...io.identityOf(f.manifest) });
        if (shed) this.touch(tab);
        this.remember(path);
      } catch (e) {
        this.forget(path);
        // The note can't be shown: report it (library or active tab), never in a new empty tab.
        const msg = `Couldn't open ${io.titleFromPath(path)}: ${e}`;
        if (this.onerror) this.onerror(msg);
        else if (this.active) this.active.error = msg;
      }
    }
  }

  /** Notes from before v0.11 hold share keys in the file. A shared one's move to the app, so its links go
   *  on working; true when the file should be written again without them. */
  private async shedKeys(doc: NoteDoc, m: io.Manifest): Promise<boolean> {
    if (!io.canSave || !m.docId || !m.shareKeys?.length) return false;
    if (!doc.ydoc.getArray("collab:links").length) return true;
    return io.shareKeysAdd(m.docId, m.shareKeys).then(() => true, () => false);
  }

  /** Where import errors go (the library shows them); without it, on the active tab. */
  onerror: ((msg: string) => void) | null = null;

  /** Another app's note opens as a new, unsaved note; a file that can't be read opens nothing. */
  private async importFile(path: string, importer: Importer, read?: Uint8Array) {
    const title = importTitle(path, importer.exts);
    try {
      const { doc, files, notice } = await importer.run(read ?? (await io.readBytes(path)), title, { template: this.templateFor(null) });
      this.add(doc, { title, files, notice: notice ?? "" });
    } catch (e) {
      const msg = `Couldn't import ${title}: ${e instanceof Error ? e.message : e}`;
      if (this.onerror) this.onerror(msg);
      else if (this.active) this.active.error = msg;
    }
  }

  /** Opens PDF bytes as a tab, asking for a password as often as needed. Cancel opens nothing. */
  async openPdf(path: string, bytes: Uint8Array) {
    const name = io.titleFromPath(path);
    let password: string | undefined;
    for (;;) {
      try {
        const { doc, files, notice } = await pdfToNote(bytes, { template: this.templateFor(path), password });
        if (password) rememberPassword(await sha256(bytes), password);
        this.add(doc, { kind: "pdf", path, title: name, files, notice: notice ?? "", wasLocked: !!password });
        this.remember(path);
        return;
      } catch (e) {
        if (!(e instanceof PdfPasswordError)) throw e;
        const pw = await new Promise<string | null>((resolve) => (this.passwordAsk = { name, wrong: e.wrong, resolve }));
        this.passwordAsk = null;
        if (pw === null) return;
        password = pw;
      }
    }
  }

  /** Template for new notes and opened PDFs at `path`; the library sets this to its folder defaults. */
  templateFor: (path: string | null) => string = () => DEFAULT_SETUP.template;

  /**
   * Appends pages (from `NoteDoc.exportPages`) to the note at `path`: through its tab if open
   * (autosave writes it), otherwise by loading, appending and writing the file directly.
   */
  async appendPages(path: string, pages: PageExport, from: Map<string, Uint8Array> = new Map()): Promise<boolean> {
    const carry = (files: Map<string, Uint8Array>) => {
      for (const name of pages.assets) {
        const b = from.get(name);
        if (b && !files.has(name)) files.set(name, b);
      }
    };
    const open = this.list.find((t) => t.path === path);
    if (open) {
      carry(open.files);
      open.doc.insertPages(open.doc.pages.length, pages);
      return true;
    }
    try {
      const f = await io.readNote(path);
      const doc = NoteDoc.load(f.doc);
      carry(f.files);
      doc.insertPages(doc.pages.length, pages);
      const temp: Tab = { ...this.blank(), doc, path, title: io.titleFromPath(path), files: f.files };
      const ok = await this.write(temp, path, true);
      doc.destroy();
      if (!ok && this.active) this.active.error = temp.error;
      return ok;
    } catch (e) {
      if (this.active) this.active.error = `Couldn't add pages to ${io.titleFromPath(path)}: ${e}`;
      return false;
    }
  }

  /** Opens or imports picked files; false when the picker was cancelled. */
  async openWithDialog(): Promise<boolean> {
    if (!io.native) return this.importPicked(await pickFiles(openFilters().flatMap((f) => f.extensions)));
    const picked = await openDialog({ multiple: true, filters: openFilters() });
    if (picked) await this.openPaths(picked);
    return !!picked;
  }

  /** Web app: files picked in the browser. Notes go into the library; PDFs and other apps' notes open as new notes. */
  async importPicked(files: File[]): Promise<boolean> {
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (/\.strata$/i.test(file.name)) {
        const path = await io.newNotePath(io.titleFromPath(file.name));
        await io.writeWebFile(path, bytes);
        await this.openPaths([path]);
      } else {
        // A folder of its own keeps two files of one name apart without changing the name, which becomes the title.
        const dir = `${io.IMPORTS}/${crypto.randomUUID()}`;
        const path = `${dir}/${file.name.replace(/[\\/]/g, "-")}`;
        await io.writeWebFile(path, bytes);
        await this.openPaths([path]);
        if (!isPdf(path, bytes)) void io.removeWebFile(dir); // imported notes keep nothing; a PDF stays until saved
      }
    }
    return files.length > 0;
  }

  /** A `.strata` copy of the tab as bytes (web app export). */
  async noteBytes(tab: Tab): Promise<Uint8Array> {
    const tmp = `${io.IMPORTS}/export-${tab.id}.strata`;
    if (!(await this.writeCopy(tab, tmp))) throw new Error(tab.error || "couldn't write the note");
    try {
      return await io.readBytes(tmp);
    } finally {
      void io.removeWebFile(tmp);
    }
  }

  /** Notes recovered from a session that ended with unsaved, untitled work. */
  async restoreRecovery() {
    for (const recovery of await io.listRecovery()) {
      try {
        const f = await io.readNote(recovery);
        this.add(NoteDoc.load(f.doc), { recovery, title: f.manifest.title || "Recovered", dirty: true, files: f.files, ...io.identityOf(f.manifest) });
      } catch {
        await io.discardRecovery(recovery);
      }
    }
  }

  /** Writes the tab to its file. A new note goes to the default notes folder; only `as` asks where. */
  async save(tab: Tab, as = false): Promise<boolean> {
    if (!io.canSave) return false;
    if (tab.kind === "pdf") return this.savePdf(tab, as);
    let path = tab.path;
    if (!path && !as) path = await io.newNotePath(tab.title, tab.folder, this.mayReplace(tab));
    // The web app has no save dialog: a copy goes beside the note, numbered.
    if (!io.native && as) path = await io.newNotePath(tab.title, tab.folder ?? (tab.path ? io.folderOf(tab.path) : null));
    else if (!path || as) {
      path = await saveDialog({ defaultPath: `${tab.title}.strata`, filters: FILTERS });
      if (!path) return false;
    }
    // Save as to another file starts a separate note: it must never merge with the original.
    const fresh = as && tab.path !== null && path !== tab.path;
    // A name picked in the dialog becomes the title; otherwise the title stays, whatever number the file got.
    const was = tab.title;
    if (as) tab.title = io.titleFromPath(path);
    if (!(await this.write(tab, path, true, false, fresh))) {
      tab.title = was;
      return false;
    }
    if (path !== tab.path) {
      if (tab.path) void io.syncSetOpen(tab.path, false);
      void io.syncSetOpen(path, true);
      tab.path = path;
      this.persist();
    }
    if (tab.recovery) {
      await io.discardRecovery(tab.recovery).catch(() => {});
      tab.recovery = null;
    }
    this.remember(path);
    if (fresh) this.onNewIdentity(tab);
    return true;
  }

  private async autosave(tab: Tab) {
    if (!this.list.includes(tab) || !tab.dirty || tab.guest) return;
    if (tab.kind === "pdf") {
      // Waits for the redaction answer; after Cancel only an explicit save asks again.
      if (tab.autosave && tab.path && tab.redact !== "hold" && !tab.saving) await this.save(tab);
      return;
    }
    if (tab.saving) {
      // One write at a time, or a new note could claim two filenames.
      tab.timer = window.setTimeout(() => ((tab.timer = 0), this.autosave(tab)), AUTOSAVE_MS);
      return;
    }
    if (tab.autosave) {
      // A new note gets its file in the notes folder on its first autosave, like a Google Doc.
      if (!tab.path) await this.save(tab);
      else await this.write(tab, tab.path, Date.now() - tab.lastSnapshot > SNAPSHOT_EVERY_MS);
    } else if (!tab.path) {
      tab.recovery ??= `${await io.recoveryDir()}/${tab.id}.strata`;
      await this.write(tab, tab.recovery, false);
      tab.dirty = true; // still not in a file of the user's
    }
  }

  /**
   * A PDF tab: Save writes a Strata PDF over its file; Save a copy as… asks for a .pdf (and its
   * mode) or a .strata note (the tab becomes that note). Universal and redacted copies never
   * replace the open file.
   */
  private async savePdf(tab: Tab, as: boolean): Promise<boolean> {
    // The web app keeps no PDF files of its own: a PDF saves as a note, with the PDF inside it.
    if (!io.native) {
      const imported = tab.path;
      const path = await io.newNotePath(tab.title, tab.folder);
      if (!(await this.write(tab, path, true))) return false;
      Object.assign(tab, { kind: "note", path });
      if (imported?.startsWith(io.IMPORTS)) void io.removeWebFile(imported);
      this.persist();
      this.remember(path);
      return true;
    }
    if (!as && tab.path) return (await this.redactCheck(tab)) && this.writePdf(tab, tab.path, { mode: "strata", dpi: 300 });
    const path = await saveDialog({ defaultPath: `${tab.title} copy.pdf`, filters: [{ name: "PDF", extensions: ["pdf"] }, ...FILTERS] });
    if (!path) return false;
    if (/\.strata$/i.test(path)) {
      if (!(await this.write(tab, path, true))) return false;
      Object.assign(tab, { kind: "note", path, title: io.titleFromPath(path) });
      this.persist();
      this.remember(path);
      return true;
    }
    const choice = await this.choosePdf(tab.doc.hasRedaction() ? "redact" : "strata");
    if (!choice) return false;
    if (choice.mode !== "strata" && path === tab.path) {
      tab.error = "A Universal or redacted copy can't replace the PDF you're editing. Choose another name.";
      return false;
    }
    if (choice.mode === "strata" && !(await this.redactCheck(tab))) return false;
    return this.writePdf(tab, path, choice);
  }

  /** Asks for a PDF mode and resolution. */
  choosePdf(mode: PdfMode): Promise<PdfChoice | null> {
    return new Promise((resolve) => (this.pdfAsk = { mode, resolve: (c) => ((this.pdfAsk = null), resolve(c)) }));
  }

  private async writePdf(tab: Tab, path: string, c: PdfChoice): Promise<boolean> {
    const rev = tab.rev;
    tab.saving = true;
    try {
      const { buildPdf } = await import("../export/pdf");
      await io.writeBytes(path, await buildPdf(tab.doc, tab.files, c.mode, { title: tab.title, dpi: c.dpi }));
    } catch (e) {
      tab.error = `Couldn't save ${tab.title}: ${e}`;
      return false;
    } finally {
      tab.saving = false;
    }
    tab.error = "";
    void io.syncSaved(path);
    if (c.mode !== "strata") return true; // a copy: the tab stays on its file
    if (path !== tab.path) {
      if (tab.path) void io.syncSetOpen(tab.path, false);
      void io.syncSetOpen(path, true);
      tab.path = path;
      tab.title = io.titleFromPath(path);
      this.persist();
      this.remember(path);
    }
    if (rev === tab.rev) tab.dirty = false;
    if (tab.wasLocked) {
      tab.wasLocked = false;
      tab.notice = PASSWORD_NOTICE;
    }
    return true;
  }

  /**
   * Redaction marks in a Strata PDF only hide what's under them. Asks once per tab session;
   * "Save a redacted copy…" goes on to the save-copy chooser, which picks Flatten & redact.
   */
  private async redactCheck(tab: Tab): Promise<boolean> {
    if (tab.redact === true || !tab.doc.hasRedaction()) return true;
    if (this.ask) return false; // already asking
    const answer = await new Promise<string | null>((resolve) => {
      this.ask = {
        title: "Redaction marks only cover the content",
        body: "It's still in the file underneath.",
        confirm: "Save anyway",
        alt: "Save a redacted copy…",
        resolve: (a) => ((this.ask = null), resolve(a)),
      };
    });
    if (answer === "") {
      tab.redact = true;
      return true;
    }
    tab.redact = "hold";
    if (answer === "alt") void this.save(tab, true);
    return false;
  }

  /** Writes a past revision (`past`, from `NoteDoc.atSnapshot`) as a new note at `path`. */
  saveRevisionCopy(tab: Tab, past: NoteDoc, path: string): Promise<boolean> {
    return this.writeCopy({ ...tab, ...copySource(past, tab.files), title: io.titleFromPath(path) }, path);
  }

  /** Writes the note as a .strata file at `path`; the tab stays on its own file. */
  writeCopy(tab: Tab, path: string): Promise<boolean> {
    return this.write(tab, path, false, true);
  }

  /**
   * Runs an exporter over `pages` of the tab and writes what it makes: one file at `path`,
   * or `<stem>-<n>.<ext>` beside it per page.
   */
  async exportTab(tab: Tab, e: Exporter, opts: Record<string, unknown>, pages: number[], path: string): Promise<boolean> {
    tab.saving = true;
    try {
      const out = await e.run({ doc: tab.doc, files: tab.files, title: tab.title, pages }, opts);
      const names = pageFileNames(path, out.length);
      for (const [i, f] of out.entries()) {
        if ("note" in f) {
          if (!(await this.writeCopy(tab, names[i]))) return false;
        } else if ("zip" in f) await io.writeZip(names[i], f.zip);
        else await io.writeBytes(names[i], f.bytes);
      }
    } catch (err) {
      tab.error = `Couldn't export ${tab.title}: ${err}`;
      return false;
    } finally {
      tab.saving = false;
    }
    tab.error = "";
    return true;
  }

  private async write(tab: Tab, path: string, snapshot: boolean, copy = false, fresh = false): Promise<boolean> {
    const rev = tab.rev;
    const started = performance.now();
    const files = new Map(tab.files);
    const now = Date.now();
    if (snapshot) files.set(`snapshots/${now}.ysnap`, tab.doc.snapshot());
    // A write after another device's ink arrived marks a revision for that device.
    const merged = copy ? null : tab.mergedFrom;
    if (merged && !snapshot) {
      snapshot = true;
      files.set(`snapshots/${now}.ysnap`, tab.doc.snapshot());
    }
    const id = nextIdentity(tab, { copy: copy || fresh, snapshot, now, device: merged ?? (await deviceLabel()) });
    tab.saving = true;
    try {
      // Thumbnails for the library and page manager; unchanged pages come from the cache.
      const thumbnails: Record<string, string> = {};
      for (const k of files.keys()) if (k.startsWith("thumbs/")) files.delete(k);
      // Every brush image the note's snapshots use goes in the file, so it opens the same anywhere.
      for (const sha of noteAssets(tab.doc.ydoc)) {
        const name = `assets/${sha}.png`;
        const png = files.has(name) ? null : await loadAsset(sha);
        if (png) files.set(name, png);
      }
      // Pictures and PDFs no longer used anywhere in the note stay out of the file.
      const keep = referencedAssets(tab.doc);
      for (const k of [...files.keys()]) if (k.startsWith("assets/") && !keep.has(k)) files.delete(k);
      const setup = tab.doc.setup;
      for (const page of tab.doc.pages.toArray()) {
        const name = `thumbs/${page.get("id")}.png`;
        thumbnails[String(page.get("id"))] = name;
        files.set(name, await pageThumb(page, setup));
      }
      // Encoding and handing over a big note each take a moment: apart, and not during a stroke.
      await calm(this.busy);
      const pages = tab.doc.pageIds;
      const doc = tab.doc.encode();
      await calm(this.busy);
      await io.writeNote(path, {
        manifest: {
          formatVersion: 5, // keep in step with strata_format::FORMAT_VERSION
          appVersion: APP_VERSION,
          title: tab.title,
          pages,
          thumbnails,
          modified: now,
          ...id,
        },
        doc,
        files,
      });
    } catch (e) {
      tab.error = `Couldn't save ${tab.title}: ${e}`;
      return false;
    } finally {
      tab.savedAt = performance.now();
      tab.writeMs = tab.savedAt - started;
      tab.saving = false;
    }
    if (copy) return true;
    if (tab.docId !== id.docId) tab.shareKeys = [];
    tab.docId = id.docId;
    tab.revisions = id.revisions;
    if (merged && tab.mergedFrom === merged) tab.mergedFrom = null;
    // Sync uploads what was just written, and learns what this tab now holds.
    void io.syncSetOpen(path, true, tab.doc.stateVector());
    void io.syncSaved(path);
    if (snapshot) {
      tab.files = files;
      tab.lastSnapshot = now;
    }
    if (rev === tab.rev) tab.dirty = false;
    tab.error = "";
    return true;
  }

  /** Removes a tab without asking anything; see `close` for the policy. */
  /** Removes each tab's files from the background loader. */
  private unsource = new Map<string, () => void>();

  private drop(tab: Tab) {
    clearTimeout(tab.timer);
    this.onClosed(tab);
    if (tab.path) void io.syncSetOpen(tab.path, false);
    this.unsource.get(tab.id)?.();
    this.unsource.delete(tab.id);
    const i = this.list.indexOf(tab);
    this.list.splice(i, 1);
    if (this.activeId === tab.id) {
      const next = this.list[Math.min(i, this.list.length - 1)];
      this.activeId = "";
      if (next) this.activate(next.id);
      else this.onEmpty();
    }
    tab.doc.destroy(); // after the engine has moved off it
    this.persist();
  }

  /**
   * Closes a tab (close button, middle-click, Ctrl+W).
   * Return false if the tab stays open.
   */
  async close(tab: Tab): Promise<boolean> {
    if (this.confirming || !(await this.settle(tab))) return false;
    await this.finish(tab);
    return true;
  }

  /**
   * Window close. Every tab is settled (saved, or the user chose) before any closes,
   * so Cancel on any one leaves all of them open.
   */
  async closeAll(): Promise<boolean> {
    if (this.confirming) return false;
    for (const tab of [...this.list]) if (!(await this.settle(tab))) return false;
    const session = localStorage.getItem(SESSION_KEY); // closing the window isn't closing the notes
    for (const tab of [...this.list]) await this.finish(tab);
    if (session) localStorage.setItem(SESSION_KEY, session);
    return true;
  }

  /** Makes a tab safe to close: true once its work is saved or the user chose to drop it. */
  private async settle(tab: Tab): Promise<boolean> {
    if (tab.guest) return true; // "Save a copy" is the guest's explicit save
    const empty = !tab.path && tab.doc.pageIds.every((_, i) => tab.doc.strokes(i).length === 0 && tab.doc.items(i).length === 0);
    if (!tab.dirty || empty) return true;
    // Autosaving: finish the pending write instead of asking.
    if (tab.autosave && io.canSave && (await this.save(tab))) return true;
    this.activate(tab.id); // show what the question is about
    const choice = await new Promise<CloseChoice>((resolve) => (this.confirming = { tab, resolve }));
    this.confirming = null;
    // Cancel leaves the tab exactly as it was; a pending autosave still runs.
    return choice === "discard" || (choice === "save" && (await this.save(tab)));
  }

  private async finish(tab: Tab) {
    if (tab.recovery) await io.discardRecovery(tab.recovery).catch(() => {});
    this.drop(tab);
  }

  setAutosave(tab: Tab, on: boolean) {
    tab.autosave = on;
    localStorage.setItem(AUTOSAVE_KEY, on ? "on" : "off");
    if (on && tab.dirty) this.autosave(tab);
  }

  move(from: number, to: number) {
    if (from === to || to < 0 || to >= this.list.length) return;
    const [t] = this.list.splice(from, 1);
    this.list.splice(to, 0, t);
  }

  cycle(step: 1 | -1) {
    const i = this.list.findIndex((t) => t.id === this.activeId);
    const next = this.list[(i + step + this.list.length) % this.list.length];
    if (next) this.activate(next.id);
  }

  private remember(path: string) {
    this.recent = [path, ...this.recent.filter((p) => p !== path)].slice(0, RECENT_MAX);
    localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
  }

  private forget(path: string) {
    this.recent = this.recent.filter((p) => p !== path);
    localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
  }
}

function loadRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((p) => typeof p === "string") : [];
  } catch {
    return [];
  }
}
