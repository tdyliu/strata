import { DEFAULT_ARRANGE, type Arrange } from "./paper";
import { arrange, type Sort } from "./arrange";
import { migratePrefs } from "./prefs";
import { PEN_GRACE_MS } from "../ink/gestures";
import { UPDATE_DEFAULTS, withUpdateDefaults, type UpdatePrefs } from "../updates.svelte";
import { folderTemplate } from "./folders";
import { canSave, lib, type LibFolder, type LibNote, type Library, type Trashed } from "./io";

export type Place = "folder" | "recent" | "bin";
export type StartView = "resume" | "home" | "new";

import { applyTheme, type ThemeChoice } from "$lib/theme/apply.svelte";

const PREFS = "strata.library";
const RECENT_COUNT = 30;

interface Prefs {
  sort: Sort;
  view: "grid" | "list";
  start: StartView;
  /** Brush image detail: standard suits modest devices, high keeps large tips and grains. */
  imageQuality: "standard" | "high";
  /** What the pen's side button does; the eraser end follows the erase choice. */
  penButton: "erase-cut" | "erase-whole" | "lasso" | "none";
  /** Frame rate cap for panning and zooming; 0 = the display's own rate. */
  fps: number;
  /** Keep a rough picture under the ink while moving (a few MB of graphics memory). */
  overview: boolean;
  /** Drawing backend; auto picks WebGPU when it is present and draws correctly (ink/gpu/pick.ts). */
  renderer: "auto" | "webgpu" | "webgl2";
  /** Open a note where it was last viewed (this device only). */
  reopenPlace: boolean;
  /** Fingers: draw until a pen is seen (auto), always draw, or only navigate. */
  finger: "auto" | "draw" | "navigate";
  /** Fingers are ignored this long after the pen was last seen, ms (palm rejection). */
  penGrace: number;
  /** The floating eraser button: auto shows it in the web app on touch screens (Apple Pencil gestures don't reach a browser). */
  eraserButton: "auto" | "show" | "hide";
  /** Draw-and-hold delay before a stroke snaps to a shape, ms; 0 = off. */
  shapeHold: number;
  /** Snapped shapes keep their handles for later edits. */
  shapesEditable: boolean;
  /** The tool rail's window edge, and whether it is shrunk to the active brush. */
  rail: { edge: "left" | "right" | "top" | "bottom"; collapsed: boolean; scale?: number };
  /** Size of every control and panel (not the ink), 0.8–1.5. */
  uiScale: number;
  /** Ways to open the tool wheel. */
  /** A finger held still on the page: lasso, tool wheel, or nothing. */
  fingerHold: "lasso" | "wheel" | "none";
  wheelRightClick: boolean;
  /** Pressing the pen's side button while hovering (offered on desktop once seen). */
  wheelPenHover: boolean;
  /** Keep a small wheel docked in a corner. */
  wheelPinned: boolean;
  /** How the controls fade while drawing: all of them, only those the pen nears, or never. */
  dim: "drawing" | "near" | "never";
  /** No toolbar at all: tools come from the tool wheel. */
  railHidden: boolean;
  /** The toolbar slides off the screen edge until a pen or pointer comes near. */
  railAuto: boolean;
  /** How pages are laid out on this device: down or across, one or two at a time. */
  arrange: Arrange;
  /** Accent colour: an ACCENTS id, or "system" for the wallpaper or Windows accent. */
  accent: string;
  /** Show a ring the size of the brush under a hovering pen. */
  penRing: boolean;
  /** Curve strokes between pen samples (off on slow devices). */
  smoothInk: boolean;
  /** The first-note tour was seen. */
  toured: boolean;
  /** A pen has been used on this device (finger "auto" navigates from then on). */
  penSeen: boolean;
  /** A hovering pen has reported its side button here, so the hover option works on this device. */
  hoverButtonSeen: boolean;
  /** In-app updates: mode, channel, how often to check. */
  updates: UpdatePrefs;
  /** App theme; System follows the OS. */
  theme: ThemeChoice;
  /** Which dark palette (a registered shade id). */
  darkShade: string;
  /** In dark theme, show "None" paper dark with its ink flipped (display only). */
  darkPages: boolean;
  /** What a plain tap on New note makes. */
  newKind: "pages" | "canvas";
  /** A new note whose name is taken: pick a free name, or replace the old note (it goes to the Bin). */
  sameName: "rename" | "replace";
  /** The welcome screen has been seen (or skipped). */
  welcomed: boolean;
}

/** The toolbar's default size: about Samsung Notes' (40 px buttons). */
export const RAIL_SCALE = 0.85;
/** Toolbar sizes the resize handle snaps between. */
export const RAIL_MIN = 0.7, RAIL_MAX = 1.3;
/** Toolbar "size" is now a width: at or past RAIL_WIDE it shows a second column. */
export const RAIL_WIDE = 1.05, RAIL_WIDE_SCALE = 1.2;
/** Interface sizes the settings slider allows. */
export const UI_MIN = 0.8, UI_MAX = 1.5;
/** Sizes being dragged in settings or on the toolbar: previewed live, saved on release. */
export const liveSizes = $state<{ ui: number | null; rail: number | null }>({ ui: null, rail: null });
const pending: { ui?: number; rail?: number } = {};
let frame = 0;
/**
 * Preview a size while it's dragged. Each change re-lays out every control, so pointer and
 * slider events (often several per frame) are merged into at most one change per frame.
 */
export function previewSize(which: "ui" | "rail", v: number) {
  pending[which] = v;
  frame ||= requestAnimationFrame(() => {
    frame = 0;
    if (pending.ui !== undefined) liveSizes.ui = pending.ui;
    if (pending.rail !== undefined) liveSizes.rail = pending.rail;
    delete pending.ui;
    delete pending.rail;
  });
}
/** End a preview (after saving, or to cancel it). */
export function endPreview(which: "ui" | "rail") {
  delete pending[which];
  liveSizes[which] = null;
}
/** The zoom that keeps a panel at its saved size while the interface size is previewed. */
export function holdZoom(saved: number): number {
  return liveSizes.ui === null ? 1 : saved / liveSizes.ui;
}

export const ANDROID = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

function loadPrefs(): Prefs {
  const d: Prefs = { sort: "modified", view: "grid", start: "home", imageQuality: "standard", penButton: "erase-cut", fps: 0, overview: true, renderer: "auto", reopenPlace: true, finger: "auto", penGrace: PEN_GRACE_MS, eraserButton: "auto", shapeHold: 500, shapesEditable: true, rail: { edge: "left", collapsed: false, scale: RAIL_SCALE }, uiScale: 1, fingerHold: "lasso", wheelRightClick: true, wheelPenHover: ANDROID, wheelPinned: false, dim: "drawing", railHidden: false, railAuto: false, arrange: DEFAULT_ARRANGE, accent: "teal", penRing: true, smoothInk: true, toured: false, penSeen: false, hoverButtonSeen: false, updates: UPDATE_DEFAULTS, theme: "system", darkShade: "dark", darkPages: true, newKind: "pages", sameName: "rename", welcomed: false };
  try {
    const saved = migratePrefs(JSON.parse(localStorage.getItem(PREFS) ?? "{}"));
    return { ...d, ...saved, updates: withUpdateDefaults(saved.updates as Partial<UpdatePrefs> | undefined) };
  } catch {
    return d;
  }
}

/** Folder colour tags: the ink swatches plus slate, so tags and ink share one palette. */
export const FOLDER_COLORS = [
  ["#1F6E78", "Teal"],
  ["#2450A8", "Cobalt"],
  ["#C8412E", "Vermilion"],
  ["#4F7A2E", "Moss"],
  ["#C99A2E", "Ochre"],
  ["#7B8588", "Slate"],
] as const;

/** The library home: browsing state over the notes folder, and the file operations. */
export class LibraryStore {
  data: Library | null = $state(null);
  bin: Trashed[] = $state([]);
  /** Current folder path; the root when empty. */
  folder = $state("");
  place: Place = $state("folder");
  query = $state("");
  tag = $state("");
  prefs: Prefs = $state(loadPrefs());

  constructor() {
    applyTheme(this.prefs);
  }
  error = $state("");
  busy = $state(false);
  /** Note path -> object URL of its first-page thumbnail. */
  thumbs: Record<string, string> = $state({});
  private thumbKey = new Map<string, string>();

  get here(): string {
    return this.folder || this.data?.root || "";
  }

  get subfolders(): LibFolder[] {
    if (this.query || this.tag || this.place !== "folder") return [];
    return (this.data?.folders ?? []).filter((f) => f.parent === this.here);
  }

  get notes(): LibNote[] {
    const all = this.data?.notes ?? [];
    if (this.place === "recent")
      return arrange(all, "modified", this.query, this.tag)
        .sort((a, b) => b.modified - a.modified)
        .slice(0, RECENT_COUNT);
    // Searching or filtering by tag looks through every folder.
    const pool = this.query || this.tag ? all : all.filter((n) => n.folder === this.here);
    return arrange(pool, this.prefs.sort, this.query, this.tag);
  }

  get tags(): string[] {
    return [...new Set((this.data?.notes ?? []).flatMap((n) => n.tags ?? []))].sort((a, b) => a.localeCompare(b));
  }

  /** Root first, down to the current folder. */
  get crumbs(): { path: string; name: string }[] {
    const root = this.data?.root ?? "";
    const out = [{ path: root, name: "Notes" }];
    let f = this.data?.folders.find((x) => x.path === this.here);
    const chain: LibFolder[] = [];
    while (f) {
      chain.unshift(f);
      const parent = f.parent;
      f = this.data?.folders.find((x) => x.path === parent);
    }
    return out.concat(chain.map((c) => ({ path: c.path, name: c.name })));
  }

  folderNoteCount(path: string): number {
    return (this.data?.notes ?? []).filter((n) => n.folder === path).length;
  }

  setPref<K extends keyof Prefs>(k: K, v: Prefs[K]) {
    this.prefs[k] = v;
    localStorage.setItem(PREFS, JSON.stringify(this.prefs));
    if (k === "theme" || k === "darkShade" || k === "accent") applyTheme(this.prefs);
  }

  open(place: Place, folder = "") {
    this.place = place;
    this.folder = folder;
    if (place === "bin") this.refreshBin();
  }

  async refresh() {
    if (!canSave) return;
    try {
      this.data = await lib.scan();
      if (this.folder && !this.data.folders.some((f) => f.path === this.folder)) this.folder = "";
      this.error = "";
      this.loadThumbs();
    } catch (e) {
      this.error = `Couldn't read the notes folder: ${e}`;
    }
  }

  async refreshBin() {
    if (canSave) this.bin = await this.run(() => lib.bin(), []);
  }

  /** Loads thumbnails for every listed note whose file changed since its thumbnail was read. */
  private async loadThumbs() {
    for (const n of this.data?.notes ?? []) {
      const key = `${n.modified}|${n.thumb}`;
      if (!n.thumb || this.thumbKey.get(n.path) === key) continue;
      this.thumbKey.set(n.path, key);
      try {
        const png = await lib.entry(n.path, n.thumb);
        if (this.thumbs[n.path]) URL.revokeObjectURL(this.thumbs[n.path]);
        this.thumbs[n.path] = URL.createObjectURL(new Blob([png as BlobPart], { type: "image/png" }));
      } catch {
        this.thumbKey.delete(n.path);
      }
    }
  }

  /** Runs a file operation, reports failure inline, and rescans. */
  private async run<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    this.busy = true;
    try {
      return await fn();
    } catch (e) {
      this.error = String(e);
      return fallback;
    } finally {
      this.busy = false;
    }
  }

  async mkdir(name: string): Promise<string | null> {
    const p = await this.run(() => lib.mkdir(this.here, name), null);
    await this.refresh();
    return p;
  }

  async rename(path: string, name: string): Promise<string | null> {
    const p = await this.run(() => lib.rename(path, name), null);
    await this.refresh();
    return p;
  }

  async move(paths: string[], dest: string): Promise<[string, string][]> {
    const pairs = await this.run(() => lib.move(paths, dest), []);
    await this.refresh();
    return pairs;
  }

  async pin(n: LibNote, pinned: boolean) {
    await this.run(() => lib.setNote(n.path, { pinned }), undefined);
    await this.refresh();
  }

  async setTags(n: LibNote, tags: string[]) {
    await this.run(() => lib.setNote(n.path, { tags }), undefined);
    await this.refresh();
  }

  /** The template new notes get at `path` (a folder, or a file in one). */
  templateFor(path: string | null): string {
    return folderTemplate(this.data?.folders ?? [], this.data?.root ?? "", path);
  }

  async setTemplate(f: LibFolder, template: string | null) {
    await this.run(() => lib.setTemplate(f.path, template), undefined);
    await this.refresh();
  }

  async color(f: LibFolder, color: string | null) {
    await this.run(() => lib.setColor(f.path, color), undefined);
    await this.refresh();
  }

  async trash(paths: string[]) {
    await this.run(() => lib.trash(paths), undefined);
    await this.refresh();
  }

  async restore(ids: string[]): Promise<string[]> {
    const out = await this.run(() => lib.restore(ids), []);
    await Promise.all([this.refresh(), this.refreshBin()]);
    return out;
  }

  async purge(ids: string[]) {
    await this.run(() => lib.purge(ids), undefined);
    await this.refreshBin();
  }
}
