/**
 * Plugin packages (docs/PLUGINS.md). A `.strata-plugin` file is a zip of `plugin.json` (what the plugin
 * adds) and, if it adds more than data, `main.js` (its code, which only ever runs in `sandbox.ts`).
 * Everything here comes from a stranger's file: `parseManifest` copies known fields out and refuses the rest.
 */
import { parseHex, type Palette } from "../color.svelte";
import type { Template } from "../doc/templates";
import type { OptionField } from "../export/registry";
import { readZip, type ZipEntry } from "../web/zip";

/** The plugin API this Strata speaks. A plugin asking for a newer one is refused. */
export const API_VERSION = 2;
export const PLUGIN_EXT = "strata-plugin";
const MAX_PACKAGE = 5 << 20;
const MAX_ENTRY = 2 << 20;

export type Permission = "read" | "pictures" | "edit";
/** What the user is told a permission means. */
export const PERMISSIONS: Record<Permission, string> = {
  read: "Read the ink and text of a note when you run it",
  pictures: "See the pictures in a note when you run it",
  edit: "Change the note when you run it (undo takes it back)",
};

export interface PluginCommand {
  id: string;
  label: string;
  keys: string[];
  /** Which pages the command is given: the one on screen, or all of them. */
  scope: "page" | "note";
  /** Options shown in a panel beside the page, which stays open while the command is used. */
  fields: OptionField[];
  defaults: Options;
  /** The panel can also run the command on each stroke as it's drawn. */
  tool: boolean;
}
export type Options = Record<string, string | number | boolean>;
export interface PluginExporter {
  id: string;
  label: string;
  ext: string;
  perPage: boolean;
  fields: OptionField[];
  defaults: Options;
}
export interface PluginImporter {
  id: string;
  label: string;
  exts: string[];
}

export interface PluginManifest {
  apiVersion: number;
  id: string;
  name: string;
  version: string;
  author: string;
  description: string;
  permissions: Permission[];
  templates: Template[];
  palettes: Palette[];
  commands: PluginCommand[];
  exporters: PluginExporter[];
  importers: PluginImporter[];
}

export interface PluginPackage {
  manifest: PluginManifest;
  code: string;
}

type Obj = Record<string, unknown>;
const bad = (why: string): never => {
  throw new Error(`plugin.json: ${why}`);
};
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

function text(o: Obj, key: string, max: number, fallback?: string): string {
  const v = o[key];
  if ((v === undefined || v === "") && fallback !== undefined) return fallback;
  if (typeof v !== "string" || !v.trim()) return bad(`"${key}" is missing`);
  // Control and direction-override characters could disguise a name in the install prompt.
  return v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, " ").trim().slice(0, max);
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
function idOf(o: Obj): string {
  return typeof o.id === "string" && ID.test(o.id) ? o.id : bad(`"id" must be lower-case letters, digits and dashes`);
}

/** A list of objects with unique ids; missing means none. */
function list<T>(o: Obj, key: string, max: number, read: (v: Obj) => T & { id: string }): T[] {
  const v = o[key];
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > max || !v.every(isObj)) return bad(`"${key}" must be a list of at most ${max}`);
  const out = v.map(read);
  if (new Set(out.map((x) => x.id)).size !== out.length) bad(`two entries in "${key}" share an id`);
  return out;
}

function num(o: Obj, key: string, min: number, max: number): number {
  const v = o[key];
  return typeof v === "number" && v >= min && v <= max ? v : bad(`"${key}" must be a number from ${min} to ${max}`);
}

/** Rulings no denser than 4 units, so a template can't stall the drawing of a page. */
function readTemplate(o: Obj): Template {
  const t: Template = { id: idOf(o), label: text(o, "label", 40) };
  if (o.rule !== undefined) t.rule = isObj(o.rule) ? { every: num(o.rule, "every", 4, 2000), top: num(o.rule, "top", 0, 5000) } : bad(`"rule" must be an object`);
  if (o.grid !== undefined) t.grid = num(o, "grid", 4, 2000);
  if (o.dots !== undefined) t.dots = num(o, "dots", 4, 2000);
  if (o.margin !== undefined) t.margin = num(o, "margin", 0, 5000);
  if (o.footer !== undefined) t.footer = num(o, "footer", 0, 5000);
  if (o.staff !== undefined) {
    if (!isObj(o.staff)) return bad(`"staff" must be an object`);
    const gap = num(o.staff, "gap", 4, 500);
    t.staff = { gap, every: num(o.staff, "every", gap * 5, 5000), top: num(o.staff, "top", 0, 5000) };
  }
  return t;
}

function readPalette(o: Obj): Palette {
  const colors = Array.isArray(o.colors) ? o.colors.map((c) => (typeof c === "string" ? parseHex(c) : null)) : [];
  if (!colors.length || colors.length > 32 || colors.some((c) => !c)) return bad(`a palette needs 1 to 32 colours like "#2450A8"`);
  return { id: idOf(o), name: text(o, "name", 40), colors: colors as string[] };
}

function readCommand(o: Obj, api: number): PluginCommand {
  // Installed plugins are read back with an empty "fields", which is fine.
  if (api < 2 && (o.tool || (Array.isArray(o.fields) && o.fields.length))) bad(`"fields" and "tool" need "apiVersion": 2`);
  const keys = o.keys ?? [];
  if (!Array.isArray(keys) || keys.length > 4 || !keys.every((k) => typeof k === "string" && k.length > 0 && k.length < 30)) return bad(`"keys" must be a list of shortcuts`);
  if (o.scope !== undefined && o.scope !== "page" && o.scope !== "note") return bad(`"scope" must be "page" or "note"`);
  return { id: idOf(o), label: text(o, "label", 60), keys: keys as string[], scope: o.scope ?? "page", ...readFields(o), tool: o.tool === true };
}

const EXT = /^[a-z0-9]{1,12}$/;
/** Strata's own files: a plugin may neither open nor write them. */
const TAKEN = new Set(["strata", "pdf"]);
const extOf = (v: unknown): string => (typeof v === "string" && EXT.test(v) && !TAKEN.has(v) ? v : bad(`"${v}" can't be used as a file extension`));

function readField(o: Obj): OptionField {
  const key = typeof o.key === "string" && /^[a-zA-Z][a-zA-Z0-9]{0,29}$/.test(o.key) ? o.key : bad("an option needs a key");
  const label = text(o, "label", 60);
  if (o.kind === "toggle") return { key, label, kind: "toggle" };
  if (o.kind === "range") {
    const min = num(o, "min", -1e6, 1e6);
    const max = num(o, "max", min, 1e6);
    return { key, label, kind: "range", min, max, step: o.step === undefined ? 1 : num(o, "step", 0.001, 1e6) };
  }
  const ok = (c: unknown): c is [string | number, string] => Array.isArray(c) && c.length === 2 && (typeof c[0] === "string" || typeof c[0] === "number") && typeof c[1] === "string";
  if (o.kind !== "select" || !Array.isArray(o.choices) || !o.choices.length || o.choices.length > 30 || !o.choices.every(ok)) return bad(`option "${key}" must be a toggle, a range, or a select with choices`);
  return { key, label, kind: "select", choices: o.choices.map(([v, l]) => [v, String(l).slice(0, 60)]) };
}

/** Options and what they start as. */
function readFields(o: Obj): { fields: OptionField[]; defaults: Options } {
  const fields = o.fields ?? [];
  if (!Array.isArray(fields) || fields.length > 12 || !fields.every(isObj)) return bad(`"fields" must be a list of at most 12`);
  const read = fields.map(readField);
  const given = isObj(o.defaults) ? o.defaults : {};
  const defaults: Options = {};
  for (const f of read) {
    const v = Object.hasOwn(given, f.key) ? given[f.key] : undefined;
    if (f.kind === "toggle") defaults[f.key] = v === true;
    else if (f.kind === "range") defaults[f.key] = typeof v === "number" && v >= f.min && v <= f.max ? v : f.min;
    else defaults[f.key] = f.choices.some(([c]) => c === v) ? (v as string | number) : f.choices[0][0];
  }
  return { fields: read, defaults };
}

const readExporter = (o: Obj): PluginExporter => ({ id: idOf(o), label: text(o, "label", 60), ext: extOf(o.ext), perPage: o.perPage === true, ...readFields(o) });

function readImporter(o: Obj): PluginImporter {
  if (!Array.isArray(o.exts) || !o.exts.length || o.exts.length > 8) return bad(`an importer needs "exts"`);
  return { id: idOf(o), label: text(o, "label", 60), exts: o.exts.map(extOf) };
}

export function parseManifest(raw: unknown): PluginManifest {
  if (!isObj(raw)) return bad("not an object");
  if (typeof raw.apiVersion !== "number" || raw.apiVersion < 1 || !Number.isInteger(raw.apiVersion)) bad(`"apiVersion" is missing`);
  if ((raw.apiVersion as number) > API_VERSION) throw new Error("This plugin needs a newer version of Strata.");
  const perms = raw.permissions ?? [];
  if (!Array.isArray(perms) || !perms.every((p) => Object.hasOwn(PERMISSIONS, p))) return bad(`"permissions" may hold "read", "pictures" and "edit"`);
  const api = raw.apiVersion as number;
  if (api < 2 && perms.includes("pictures")) bad(`"pictures" needs "apiVersion": 2`);
  const m: PluginManifest = {
    apiVersion: raw.apiVersion as number,
    id: idOf(raw),
    name: text(raw, "name", 60),
    version: text(raw, "version", 20),
    author: text(raw, "author", 60, ""),
    description: text(raw, "description", 300, ""),
    permissions: (["read", "pictures", "edit"] as const).filter((p) => perms.includes(p)),
    templates: list(raw, "templates", 40, readTemplate),
    palettes: list(raw, "palettes", 20, readPalette),
    commands: list(raw, "commands", 40, (o) => readCommand(o, api)),
    exporters: list(raw, "exporters", 10, readExporter),
    importers: list(raw, "importers", 10, readImporter),
  };
  if (m.commands.some((c) => c.tool) && !(m.permissions.includes("read") && m.permissions.includes("edit"))) bad(`a tool needs the "read" and "edit" permissions`);
  if (m.commands.length && !m.permissions.length) bad("commands need a permission");
  if (m.exporters.length && !m.permissions.includes("read")) bad(`exporters need the "read" permission`);
  return m;
}

/** Whether the plugin runs code, rather than only adding templates and palettes. */
export const hasCode = (m: PluginManifest) => m.commands.length + m.exporters.length + m.importers.length > 0;

export function makePackage(manifestJson: string, code: string): PluginPackage {
  let raw: unknown;
  try {
    raw = JSON.parse(manifestJson.replace(/^\uFEFF/, ""));
  } catch (e) {
    return bad(e instanceof Error ? e.message : String(e));
  }
  const manifest = parseManifest(raw);
  if (hasCode(manifest) && !code.trim()) throw new Error("The plugin has no main.js.");
  return { manifest, code: hasCode(manifest) ? code : "" };
}

/** Inflates at most `MAX_ENTRY` bytes: a zip's stated sizes can lie. */
async function entryText(e: ZipEntry): Promise<string> {
  const body = new Blob([e.raw as BlobPart]).stream();
  const reader = (e.deflated ? body.pipeThrough(new DecompressionStream("deflate-raw")) : body).getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > MAX_ENTRY) {
      void reader.cancel().catch(() => {});
      throw new Error(`${e.name} is too big.`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(await new Blob(chunks as BlobPart[]).arrayBuffer());
}

/** Reads a `.strata-plugin` file. Zipping the plugin's folder rather than its contents is fine too. */
export async function readPackage(bytes: Uint8Array): Promise<PluginPackage> {
  if (bytes.length > MAX_PACKAGE) throw new Error("The plugin is too big.");
  let entries: ZipEntry[];
  try {
    entries = readZip(bytes);
  } catch {
    throw new Error("This isn't a Strata plugin.");
  }
  const at = entries.find((e) => /^([^/]+\/)?plugin\.json$/.test(e.name));
  if (!at) throw new Error("This isn't a Strata plugin: it has no plugin.json.");
  const main = entries.find((e) => e.name === at.name.replace("plugin.json", "main.js"));
  return makePackage(await entryText(at), main ? await entryText(main) : "");
}
