/** Keyboard commands: one registry, default chords, user overrides saved in localStorage. */

export interface Command {
  id: string;
  label: string;
  /** Default chords, e.g. "Ctrl+Z", "Ctrl+Shift+Z", "Tab", "[". */
  keys: string[];
  run: () => void;
  /** Only runs (and only claims its keys) while this holds. */
  when?: () => boolean;
}

const KEY = "strata.keys";
const MODS = ["Ctrl", "Alt", "Shift"] as const;
const commands = new Map<string, Command>();
let overrides: Record<string, string[]> = load();

function load(): Record<string, string[]> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
}

function save() {
  if (Object.keys(overrides).length) localStorage.setItem(KEY, JSON.stringify(overrides));
  else localStorage.removeItem(KEY);
}

const mac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? "");

function keyName(k: string): string {
  if (k === " ") return "Space";
  return k.length === 1 ? k.toUpperCase() : k;
}

/** Canonical form of a written chord: modifiers in Ctrl, Alt, Shift order, letters upper case. */
export function normChord(chord: string): string {
  const parts = chord.split("+");
  // A trailing "+" is the plus key itself ("Ctrl++").
  const k = chord.endsWith("++") ? "+" : parts.pop()!;
  const mods = new Set(parts.filter(Boolean));
  return [...MODS.filter((m) => mods.has(m)), keyName(k)].join("+");
}

/** The chord a key event spells; "" for a lone modifier. ⌘ counts as Ctrl on macOS. */
export function chordOf(e: KeyboardEvent): string {
  if (["Control", "Shift", "Alt", "Meta", "AltGraph"].includes(e.key)) return "";
  const ctrl = e.ctrlKey || (mac() && e.metaKey);
  return [ctrl && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", keyName(e.key)].filter(Boolean).join("+");
}

const TEXT_TYPES = new Set(["text", "search", "email", "url", "tel", "password", "number", "date", "time"]);
/** Typing in a field, or anywhere inside an open modal dialog: commands stay out. */
function typing(t: EventTarget | null): boolean {
  const el = t as { tagName?: string; type?: string; isContentEditable?: boolean; closest?: (s: string) => unknown } | null;
  if (!el?.tagName) return false;
  if (el.closest?.("dialog[open]")) return true;
  if (el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "SELECT") return true;
  return el.tagName === "INPUT" && TEXT_TYPES.has(el.type ?? "text");
}

/** Registers a command (replacing one with the same id); returns its unregister. */
export function registerCommand(c: Command): () => void {
  commands.set(c.id, { ...c, keys: c.keys.map(normChord) });
  return () => commands.get(c.id)?.run === c.run && commands.delete(c.id);
}

export function listCommands(): Command[] {
  return [...commands.values()];
}

export function keysOf(id: string): string[] {
  return overrides[id] ?? commands.get(id)?.keys ?? [];
}

/** Runs the first command bound to the event's chord. Text fields are never intercepted. */
export function dispatch(e: KeyboardEvent): boolean {
  if (typing(e.target)) return false;
  const chord = chordOf(e);
  if (!chord) return false;
  for (const c of commands.values()) {
    if (!keysOf(c.id).includes(chord) || (c.when && !c.when())) continue;
    e.preventDefault();
    c.run();
    return true;
  }
  return false;
}

/** Sets a command's chords; matching its defaults clears the override. */
export function bind(id: string, keys: string[]) {
  const next = keys.map(normChord);
  const def = commands.get(id)?.keys ?? [];
  if (next.length === def.length && next.every((k, i) => k === def[i])) delete overrides[id];
  else overrides[id] = next;
  save();
}

export function resetBindings() {
  overrides = {};
  save();
}

/** Commands (other than `except`) already bound to a chord. */
export function conflicts(chord: string, except?: string): string[] {
  const c = normChord(chord);
  return listCommands()
    .filter((x) => x.id !== except && keysOf(x.id).includes(c))
    .map((x) => x.id);
}

/** Test hook: forget every registration and reload overrides. */
export function clearCommands() {
  commands.clear();
  overrides = load();
}
