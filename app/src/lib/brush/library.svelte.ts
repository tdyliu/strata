import { invoke } from "@tauri-apps/api/core";
import { native } from "../doc/io";
import { normalize, type BrushDef } from "./def";
import { brushSets } from "./defaults";

/** A brush in the device library. `base` = the built-in id it derives from, for Reset. */
export interface LibBrush {
  id: string;
  base: string | null;
  def: BrushDef;
}

export interface LibSet {
  id: string;
  name: string;
  brushes: LibBrush[];
}

/** Where the library's JSON lives: a file in the app config dir, or localStorage in a plain browser. */
export interface LibIO {
  load(): Promise<string | null>;
  save(json: string): Promise<void>;
  /** Moves an unparseable library file aside. */
  backup(): Promise<void>;
}

const KEY = "strata.brushlib";
const nativeIO: LibIO = {
  load: () => invoke<string | null>("brushlib_load"),
  save: (json) => invoke("brushlib_save", { json }),
  backup: () => invoke("brushlib_backup"),
};
const webIO: LibIO = {
  load: async () => globalThis.localStorage?.getItem(KEY) ?? null,
  save: async (json) => globalThis.localStorage?.setItem(KEY, json),
  backup: async () => {
    const t = globalThis.localStorage?.getItem(KEY);
    if (t != null) globalThis.localStorage.setItem(`${KEY}.bad-${Date.now()}`, t);
  },
};

const QUICK = ["pencil-hb", "fineliner", "ballpoint", "marker", "highlighter", "eraser"].map((s) => `strata.${s}`);
const MAX_QUICK = 12;
const SAVE_MS = 500;

export class BrushLibrary {
  sets: LibSet[] = $state([]);
  /** Active LibBrush id. */
  active = $state("");
  /** Up to 6 quick-slot brush ids. */
  quick: string[] = $state([]);
  /** Built-in ids already offered, so a removed built-in is not re-added and new ones in later versions are. */
  private seen: string[] = [];
  /** Each brush's own ink, by brush id (a highlighter stays yellow when the pen goes back to black). */
  colors: Record<string, string> = $state({});
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The library file exists but couldn't be read or parsed: this session never writes over it. */
  readOnly = false;
  private pending: Promise<void> = Promise.resolve();

  constructor(private io: LibIO = native ? nativeIO : webIO) {}

  async load(): Promise<void> {
    let raw: unknown = null;
    let text: string | null = null;
    try {
      text = await this.io.load();
    } catch (e) {
      // Locked or unreadable: use the built-ins for now, and never write over the user's file.
      console.error("brush library unreadable; not saving this session", e);
      this.readOnly = true;
    }
    try {
      raw = JSON.parse(text ?? "null");
    } catch {
      // Corrupt: keep a copy aside, then start fresh. If the copy fails, don't overwrite it.
      await this.io.backup().catch((e) => {
        console.error("couldn't back up the corrupt brush library; not saving this session", e);
        this.readOnly = true;
      });
    }
    const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const sets = parseSets(o.sets);
    this.colors = o.colors && typeof o.colors === "object" ? Object.fromEntries(Object.entries(o.colors as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
    this.seen = Array.isArray(o.seen) ? o.seen.filter((x): x is string => typeof x === "string") : [];
    const fresh = this.seen.length === 0;
    for (const bs of brushSets()) {
      for (const b of bs.brushes) {
        if (this.seen.includes(b.id)) continue;
        this.seen.push(b.id);
        let set = sets.find((s) => s.id === bs.id);
        if (!set) sets.push((set = { id: bs.id, name: bs.name, brushes: [] }));
        set.brushes.push({ id: b.id, base: b.id, def: b.def });
      }
    }
    this.sets = sets;
    const ids = new Set(sets.flatMap((s) => s.brushes.map((b) => b.id)));
    const quick = Array.isArray(o.quick) ? o.quick : fresh ? QUICK : [];
    this.quick = quick.filter((id): id is string => typeof id === "string" && ids.has(id)).slice(0, MAX_QUICK);
    this.active = typeof o.active === "string" && ids.has(o.active) ? o.active : (this.quick[0] ?? [...ids][0] ?? "");
    if (fresh) this.save();
  }

  /** Remembers the ink a brush was last used with. */
  setColor(id: string, color: string) {
    if (!id || this.colors[id] === color) return;
    this.colors = { ...this.colors, [id]: color };
    this.save();
  }

  find(id: string): LibBrush | undefined {
    for (const s of this.sets) for (const b of s.brushes) if (b.id === id) return b;
  }

  /** The active brush's def, or null when the library is empty. */
  get def(): BrushDef | null {
    return this.find(this.active)?.def ?? null;
  }

  update(id: string, def: BrushDef): void {
    const b = this.find(id);
    const d = normalize(def);
    if (!b || !d) return;
    b.def = d;
    this.save();
  }

  /** Copies a brush right after itself; returns the new id. */
  duplicate(id: string): string {
    const [set, i] = this.locate(id);
    const b = set.brushes[i];
    const copy: LibBrush = { id: crypto.randomUUID(), base: b.base, def: { ...$state.snapshot(b.def), name: `${b.def.name} copy` } };
    set.brushes.splice(i + 1, 0, copy);
    this.save();
    return copy.id;
  }

  /** Puts back the current built-in def; no-op for brushes with no base. */
  reset(id: string): void {
    const b = this.find(id);
    const base = b?.base && brushSets().flatMap((s) => s.brushes).find((x) => x.id === b.base);
    if (!b || !base) return;
    b.def = base.def;
    this.save();
  }

  /** Removes a brush (never the last one). The active brush moves to its neighbour. */
  remove(id: string): void {
    if (this.sets.reduce((n, s) => n + s.brushes.length, 0) <= 1) return;
    const [set, i] = this.locate(id);
    set.brushes.splice(i, 1);
    this.quick = this.quick.filter((q) => q !== id);
    if (this.active === id) {
      this.active = (set.brushes[i] ?? set.brushes[i - 1] ?? this.sets.flatMap((s) => s.brushes)[0]).id;
    }
    this.save();
  }

  /** Adds the sets of a brush pack's `pack.json` under new ids; returns how many brushes were added. */
  importSets(json: string): number {
    let raw: unknown;
    try {
      raw = JSON.parse(json);
    } catch {
      return 0;
    }
    let n = 0;
    for (const s of parseSets((raw as { sets?: unknown } | null)?.sets)) {
      if (!s.brushes.length) continue;
      const brushes = s.brushes.map((b) => ({ id: crypto.randomUUID(), base: null, def: b.def }));
      this.sets.push({ id: crypto.randomUUID(), name: s.name, brushes });
      n += brushes.length;
    }
    if (n) this.save();
    return n;
  }

  addSet(name: string): string {
    const id = crypto.randomUUID();
    this.sets.push({ id, name, brushes: [] });
    this.save();
    return id;
  }

  moveBrush(id: string, toSet: string, index: number): void {
    const to = this.sets.find((s) => s.id === toSet);
    if (!to) return;
    const [from, i] = this.locate(id);
    const [b] = from.brushes.splice(i, 1);
    to.brushes.splice(Math.max(0, Math.min(index, to.brushes.length)), 0, b);
    this.save();
  }

  /** Writes now if a save is pending. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
      this.write();
    }
    await this.pending;
  }

  /** Debounced: the whole library is written 500 ms after the last change. */
  save(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.write();
    }, SAVE_MS);
  }

  private write() {
    if (this.readOnly) return;
    const json = JSON.stringify({ v: 1, sets: $state.snapshot(this.sets), active: this.active, quick: this.quick, seen: this.seen, colors: this.colors });
    this.pending = this.pending.then(() => this.io.save(json)).catch((e) => console.error("brush library save failed", e));
  }

  private locate(id: string): [LibSet, number] {
    for (const s of this.sets) {
      const i = s.brushes.findIndex((b) => b.id === id);
      if (i >= 0) return [s, i];
    }
    throw new Error(`no brush ${id}`);
  }
}

/** Sets from untrusted JSON: entries without an id are dropped, and each def goes through `normalize`. */
function parseSets(v: unknown): LibSet[] {
  const sets: LibSet[] = [];
  for (const s of Array.isArray(v) ? v : []) {
    if (!s || typeof s.id !== "string" || !Array.isArray(s.brushes)) continue;
    const brushes: LibBrush[] = [];
    for (const b of s.brushes) {
      const def = b && typeof b.id === "string" ? normalize(b.def) : null;
      if (def) brushes.push({ id: b.id, base: typeof b.base === "string" ? b.base : null, def });
    }
    sets.push({ id: s.id, name: typeof s.name === "string" ? s.name.slice(0, 100) : "Brushes", brushes });
  }
  return sets;
}

export const library = new BrushLibrary();
