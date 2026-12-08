import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { IDENTITY, type View } from "../ink/camera";
import { LOAD, NoteDoc } from "./note";
import * as io from "./io";

const APP_VERSION = "0.2.0";
const AUTOSAVE_MS = 2000;
/** A revision marker at most this often during autosave; explicit saves always add one. */
const SNAPSHOT_EVERY_MS = 5 * 60_000;
const RECENT_KEY = "strata.recent";
const RECENT_MAX = 12;
/** The autosave choice last made, used for new tabs. */
const AUTOSAVE_KEY = "strata.autosave";
const FILTERS = [{ name: "Strata note", extensions: ["strata"] }];

export interface Tab {
  id: string;
  doc: NoteDoc;
  title: string;
  /** The user's file, or null while untitled. */
  path: string | null;
  /** Autosave copy for untitled notes, deleted once the note is saved or closed. */
  recovery: string | null;
  /** Edits not yet in the user's file. */
  dirty: boolean;
  /** Write to the user's file 2 s after each edit. Untitled notes always keep a recovery copy. */
  autosave: boolean;
  /** A write is in flight. */
  saving: boolean;
  view: View;
  /** Entries carried through from the opened file (snapshots, later assets and thumbs). */
  files: Map<string, Uint8Array>;
  /** Bumped per edit; a save clears `dirty` only if nothing changed while it ran. */
  rev: number;
  lastSnapshot: number;
  timer: number;
  error: string;
}

export type CloseChoice = "save" | "discard" | "cancel";

export class Tabs {
  list: Tab[] = $state([]);
  activeId = $state("");
  recent: string[] = $state(loadRecent());
  /** Set while the close dialog is open; the dialog calls `resolve` with the user's choice. */
  confirming: { tab: Tab; resolve: (c: CloseChoice) => void } | null = $state(null);
  /** Called when the active tab changes, so the engine can show it and the old tab keep its view. */
  onActivate: (next: Tab, prev: Tab | undefined) => void = () => {};

  get active(): Tab | undefined {
    return this.list.find((t) => t.id === this.activeId);
  }

  private add(doc: NoteDoc, init: Partial<Tab>): Tab {
    const untitled = this.list.filter((t) => !t.path && t.title.startsWith("Untitled")).length;
    const raw: Tab = {
      id: crypto.randomUUID(),
      doc,
      title: untitled ? `Untitled ${untitled + 1}` : "Untitled",
      path: null,
      recovery: null,
      dirty: false,
      autosave: localStorage.getItem(AUTOSAVE_KEY) !== "off",
      saving: false,
      view: IDENTITY,
      files: new Map(),
      rev: 0,
      lastSnapshot: 0,
      timer: 0,
      error: "",
      ...init,
    };
    this.list.push(raw);
    const tab = this.list.at(-1)!; // the reactive proxy
    doc.ydoc.on("update", (_u: Uint8Array, origin: unknown) => {
      if (origin === LOAD) return;
      tab.dirty = true;
      tab.rev++;
      if (io.native) {
        clearTimeout(tab.timer);
        tab.timer = window.setTimeout(() => this.autosave(tab), AUTOSAVE_MS);
      }
    });
    this.activate(tab.id);
    return tab;
  }

  activate(id: string) {
    const prev = this.active;
    const next = this.list.find((t) => t.id === id);
    if (!next || prev === next) return;
    this.activeId = id;
    this.onActivate(next, prev);
  }

  newNote(): Tab {
    return this.add(NoteDoc.create(), {});
  }

  /** Opens files as tabs; a file that is already open just comes to the front. */
  async openPaths(paths: string[]) {
    for (const path of paths) {
      const open = this.list.find((t) => t.path === path);
      if (open) {
        this.activate(open.id);
        continue;
      }
      try {
        const f = await io.readNote(path);
        const title = path.startsWith("content:") && f.manifest.title ? f.manifest.title : io.titleFromPath(path);
        this.add(NoteDoc.load(f.doc), { path, title, files: f.files });
        this.remember(path);
      } catch (e) {
        this.forget(path);
        // The note can't be shown, so report on the active tab rather than a modal.
        const t = this.active ?? this.newNote();
        t.error = `Couldn't open ${io.titleFromPath(path)}: ${e}`;
      }
    }
  }

  async openWithDialog() {
    const picked = await openDialog({ multiple: true, filters: FILTERS });
    if (picked) await this.openPaths(picked);
  }

  /** Notes recovered from a session that ended with unsaved, untitled work. */
  async restoreRecovery() {
    for (const recovery of await io.listRecovery()) {
      try {
        const f = await io.readNote(recovery);
        this.add(NoteDoc.load(f.doc), { recovery, title: f.manifest.title || "Recovered", dirty: true, files: f.files });
      } catch {
        await io.discardRecovery(recovery);
      }
    }
  }

  /** Writes the tab to its file. A new note goes to the default notes folder; only `as` asks where. */
  async save(tab: Tab, as = false): Promise<boolean> {
    if (!io.native) return false;
    let path = tab.path;
    if (!path && !as) path = await io.newNotePath(tab.title);
    if (!path || as) {
      path = await saveDialog({ defaultPath: `${tab.title}.strata`, filters: FILTERS });
      if (!path) return false;
    }
    if (!(await this.write(tab, path, true))) return false;
    if (path !== tab.path) {
      tab.path = path;
      tab.title = io.titleFromPath(path);
    }
    if (tab.recovery) {
      await io.discardRecovery(tab.recovery).catch(() => {});
      tab.recovery = null;
    }
    this.remember(path);
    return true;
  }

  private async autosave(tab: Tab) {
    if (!this.list.includes(tab) || !tab.dirty) return;
    if (tab.saving) {
      // One write at a time, or a new note could claim two filenames.
      tab.timer = window.setTimeout(() => this.autosave(tab), AUTOSAVE_MS);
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

  private async write(tab: Tab, path: string, snapshot: boolean): Promise<boolean> {
    const rev = tab.rev;
    const files = new Map(tab.files);
    const now = Date.now();
    if (snapshot) files.set(`snapshots/${now}.ysnap`, tab.doc.snapshot());
    tab.saving = true;
    try {
      await io.writeNote(path, {
        manifest: {
          formatVersion: 1,
          appVersion: APP_VERSION,
          title: tab.title,
          pages: tab.doc.pageIds,
          thumbnails: {},
          modified: now,
        },
        doc: tab.doc.encode(),
        files,
      });
    } catch (e) {
      tab.error = `Couldn't save ${tab.title}: ${e}`;
      return false;
    } finally {
      tab.saving = false;
    }
    if (snapshot) {
      tab.files = files;
      tab.lastSnapshot = now;
    }
    if (rev === tab.rev) tab.dirty = false;
    tab.error = "";
    return true;
  }

  /** Removes a tab without asking anything; see `close` for the policy. */
  private drop(tab: Tab) {
    clearTimeout(tab.timer);
    const i = this.list.indexOf(tab);
    this.list.splice(i, 1);
    tab.doc.destroy();
    if (this.activeId === tab.id) {
      const next = this.list[Math.min(i, this.list.length - 1)] ?? this.newNote();
      this.activeId = "";
      this.activate(next.id);
    }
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
    for (const tab of [...this.list]) await this.finish(tab);
    return true;
  }

  /** Makes a tab safe to close: true once its work is saved or the user chose to drop it. */
  private async settle(tab: Tab): Promise<boolean> {
    const empty = !tab.path && tab.doc.pageIds.every((_, i) => tab.doc.strokes(i).length === 0);
    if (!tab.dirty || empty) return true;
    // Autosaving: finish the pending write instead of asking.
    if (tab.autosave && io.native && (await this.save(tab))) return true;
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
