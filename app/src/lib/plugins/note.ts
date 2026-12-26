/**
 * A note as plugins see it (docs/PLUGINS.md): plain pages of strokes and text, in and out. What a plugin
 * returns is checked field by field here before any of it reaches the note.
 */
import { brushKind } from "../brush/kind";
import { parseHex } from "../color.svelte";
import { template } from "../doc/templates";
import { fromY, NoteDoc, readPoints } from "../doc/note";
import { readItem, type ImageItem, type Item, type TextItem, type TextStyle } from "../doc/items";
import { layerOf } from "../doc/layers";
import { pageSizeOf, unbounded } from "../doc/paper";
import { addPicture, imageExt, strokeFrom, type Tool } from "../import/map";
import { canvasMeasure } from "../items/editing";
import { layoutText } from "../items/textlayout";
import { sha256 } from "../brush/assets";
import { POINT_STRIDE, type Stroke } from "../ink/stroke";
import type { Imported } from "../pdf/import";

export type PluginPoint = [x: number, y: number, pressure: number];
export interface PluginStroke {
  id: string;
  points: PluginPoint[];
  color: string;
  size: number;
  tool: Tool;
}
export interface PluginText {
  id: string;
  /** Top-left corner. */
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  size: number;
  color: string;
  font: string;
}
export interface PluginImage {
  id: string;
  /** Top-left corner before turning, and the size. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Degrees clockwise about the middle. */
  rot: number;
  /** The part shown, as fractions of the picture: [x, y, w, h]. */
  crop?: [number, number, number, number];
  type: "image/png" | "image/jpeg";
  /** Absent if the file is missing. */
  bytes?: Uint8Array;
}
export interface PluginPage {
  /** Position in the note, from 0. */
  index: number;
  /** null on an infinite canvas. */
  width: number | null;
  height: number | null;
  strokes: PluginStroke[];
  texts: PluginText[];
  /** Empty without the "pictures" permission. */
  images: PluginImage[];
}

/** Totals one answer may hold. */
const MAX_STROKES = 20_000;
const MAX_POINTS = 1_000_000;
const MAX_STAMPS = 4_000_000;
const MAX_TEXTS = 5_000;
const MAX_TEXT = 1_000_000;
/** One text box, and one unbroken word in it: wrapping a word that doesn't fit is slow. */
const MAX_BOX = 20_000;
const MAX_WORD = 300;
const MAX_IMAGES = 500;
/** Picture bytes one call may be given, or answer with. */
const MAX_IMAGE_BYTES = 200 << 20;
const MAX_PAGES = 1_000;
/** Farthest a point may be from its page's corner. */
const FAR = 100_000;

const r2 = (v: number) => Math.round(v * 100) / 100;

const isText = (it: Item): it is TextItem => (it.kind === "text" || it.kind === "sticky") && typeof it.text === "string";

const isImage = (it: Item): it is ImageItem => it.kind === "image" && typeof it.asset === "string";

/**
 * The visible ink and typed text of some pages; `read` false leaves only the page sizes. `file` finds a
 * picture's bytes, for a plugin that may see pictures; `only` keeps just that stroke.
 */
export function pagesFor(doc: NoteDoc, indices: number[], read = true, file?: (name: string) => Uint8Array | undefined, only?: string): PluginPage[] {
  const setup = doc.setup;
  let sent = 0;
  return indices.map((index) => {
    const [w, h] = pageSizeOf(setup, doc.pages.get(index));
    const page: PluginPage = { index, width: unbounded(setup) ? null : r2(w), height: unbounded(setup) ? null : r2(h), strokes: [], texts: [], images: [] };
    if (!read && !file) return page;
    const layers = doc.layers(index);
    const hidden = new Set(layers.filter((l) => l.hidden).map((l) => l.id));
    if (read) for (const m of doc.strokes(index)) {
      if (only !== undefined && m.get("id") !== only) continue;
      if (hidden.has(layerOf(m.get("layer"), layers))) continue;
      const s = fromY(m);
      if (s.def.eraser) continue;
      const kind = brushKind(s.def);
      const points: PluginPoint[] = [];
      for (let i = 0; i + 2 < s.points.length; i += POINT_STRIDE) points.push([r2(s.points[i]), r2(s.points[i + 1]), r2(s.points[i + 2])]);
      page.strokes.push({ id: s.id, points, color: s.color, size: s.size, tool: kind === "highlighter" || kind === "pencil" ? kind : "pen" });
    }
    if (only !== undefined) return page;
    for (const m of doc.items(index)) {
      const it = readItem(m);
      if (file && isImage(it) && !hidden.has(layerOf(it.layer, layers))) {
        const bytes = file(`${it.asset}.${it.ext}`);
        sent += bytes?.length ?? 0;
        if (sent > MAX_IMAGE_BYTES) return fail("there are too many pictures for a plugin here");
        page.images.push({ id: it.id, x: r2(it.x - it.w / 2), y: r2(it.y - it.h / 2), w: r2(it.w), h: r2(it.h), rot: r2(it.rot), ...(it.crop ? { crop: it.crop } : {}), type: it.ext === "png" ? "image/png" : "image/jpeg", bytes });
        continue;
      }
      if (!read) continue;
      if (!isText(it) || (it.kind === "text" && hidden.has(layerOf(it.layer, layers)))) continue;
      page.texts.push({ id: it.id, x: r2(it.x - it.w / 2), y: r2(it.y - it.h / 2), w: r2(it.w), h: r2(it.h), text: it.text, size: it.style?.size ?? 16, color: it.style?.color ?? "#22282A", font: it.style?.font ?? "sans" });
    }
    return page;
  });
}

// ---- reading what a plugin returned ------------------------------------------------

type Obj = Record<string, unknown>;
const fail = (why: string): never => {
  throw new Error(why);
};
const obj = (v: unknown, what: string): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : fail(`${what} isn't an object`));
function arr(v: unknown, what: string, max: number): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return fail(`${what} isn't a list`);
  return v.length > max ? fail(`too many ${what} (at most ${max})`) : v;
}
const num = (v: unknown, what: string, min: number, max: number): number => (typeof v === "number" && v >= min && v <= max ? v : fail(`${what} must be a number from ${min} to ${max}`));
const color = (v: unknown): string => (v === undefined ? "#22282A" : ((typeof v === "string" && parseHex(v)) || fail(`"${String(v).slice(0, 20)}" isn't a colour like #2450A8`)));

/** Counts across one answer, so many small lists can't add up to a frozen page. */
class Budget {
  points = 0;
  stamps = 0;
  chars = 0;

  readPoints(v: unknown): PluginPoint[] {
    const raw = arr(v, "points", MAX_POINTS);
    if (!raw.length) fail("a stroke has no points");
    this.points += raw.length;
    if (this.points > MAX_POINTS) fail("too many points");
    return raw.map((p) => {
      if (!Array.isArray(p)) return fail("a point must be [x, y, pressure]");
      return [num(p[0], "x", -FAR, FAR), num(p[1], "y", -FAR, FAR), p[2] === undefined ? 1 : num(p[2], "pressure", 0, 1)];
    });
  }
  /** `find` looks up the stroke whose brush a new one copies. */
  stroke(v: unknown, layer?: string, find?: (id: string) => Stroke | undefined): Stroke {
    const o = obj(v, "a stroke");
    const tool = o.tool ?? "pen";
    if (tool !== "pen" && tool !== "pencil" && tool !== "highlighter") return fail(`tool must be "pen", "pencil" or "highlighter"`);
    const s = strokeFrom({ points: this.readPoints(o.points), color: color(o.color), size: o.size === undefined ? 2 : num(o.size, "size", 0.1, 500), tool, layer, like: typeof o.like === "string" ? find?.(o.like) : undefined });
    this.stamps += s.count;
    return this.stamps > MAX_STAMPS ? fail("too much ink") : s;
  }
  text(v: unknown): string {
    if (typeof v !== "string") return fail("text must be a string");
    if (v.length > MAX_BOX) return fail(`a text box may hold at most ${MAX_BOX} characters`);
    if (v.split(/[ \n]/).some((w) => w.length > MAX_WORD)) return fail(`a word may be at most ${MAX_WORD} characters long`);
    this.chars += v.length;
    return this.chars > MAX_TEXT ? fail("too much text") : v;
  }
  textBox(v: unknown) {
    const o = obj(v, "a text box");
    return {
      text: this.text(o.text),
      at: {
        x: num(o.x, "x", -FAR, FAR),
        y: num(o.y, "y", -FAR, FAR),
        size: o.size === undefined ? 16 : num(o.size, "size", 1, 500),
        color: color(o.color),
        font: (o.font === "serif" || o.font === "mono" ? o.font : "sans") as TextStyle["font"],
        w: o.w === undefined ? undefined : num(o.w, "w", 10, FAR),
      },
    };
  }
}

/** Height of typed text wrapped to a width, as the page draws it; an estimate where there's no canvas (tests). */
function textHeight(text: string, style: TextStyle, w: number): number {
  return typeof OffscreenCanvas === "undefined" ? layoutText(text, style, w, (s) => s.length * style.size * 0.55).height : canvasMeasure(text, style, w);
}

/** Adds a text box whose top-left is (x, y). */
function putText(doc: NoteDoc, page: number, t: ReturnType<Budget["textBox"]>, layer?: string) {
  const { x, y, size, color, font } = t.at;
  const style: TextStyle = { font, size, color, align: "left", bold: false, italic: false };
  const w = t.at.w ?? Math.max(40, Math.max(...t.text.split("\n").map((l) => l.length)) * size * 0.6);
  const h = textHeight(t.text, style, w);
  doc.addItem(page, { kind: "text", text: t.text, style, x: x + w / 2, y: y + h / 2, w, h, rot: 0, opacity: 1, layer });
}

/** The page index an addition names; it must be one the plugin was given. */
function pageIn(v: unknown, given: number[], fallback: number): number {
  const at = v === undefined ? fallback : v;
  return given.includes(at as number) ? (at as number) : fail(`page ${String(at).slice(0, 10)} wasn't given to it`);
}

export interface Given {
  /** Ids of the pages the plugin was given, by the index it knew them under. */
  pages: Map<number, string>;
  /** Page on screen: where additions go by default. */
  page: number;
  /** Layer for additions to that page. */
  layer?: string;
  /** Whether it was given pictures, so may move and remove them. */
  pictures?: boolean;
  /** Pictures it returned, from `readPictures`. */
  added?: NewPicture[];
}

export interface NewPicture {
  page: unknown;
  asset: string;
  ext: "png" | "jpg";
  bytes: Uint8Array;
  at: { x: number; y: number; w: number; h: number };
}

const boxOf = (o: Obj) => ({ x: num(o.x, "x", -FAR, FAR), y: num(o.y, "y", -FAR, FAR), w: num(o.w, "w", 1, FAR), h: num(o.h, "h", 1, FAR) });
function imageBytes(o: Obj): Uint8Array {
  return o.bytes instanceof Uint8Array ? o.bytes : fail("an image needs its bytes as a Uint8Array");
}

/** The pictures in an answer, checked and named by their contents (which takes a moment, so apart from `applyEdits`). */
export async function readPictures(answer: unknown): Promise<NewPicture[]> {
  const images = answer && typeof answer === "object" ? arr((answer as Obj).images, "images", MAX_IMAGES) : [];
  let total = 0;
  const out: NewPicture[] = [];
  for (const v of images) {
    const o = obj(v, "an image");
    const bytes = imageBytes(o);
    total += bytes.length;
    if (total > MAX_IMAGE_BYTES) return fail("too many pictures");
    const ext = imageExt(bytes) ?? fail("an image isn't a PNG or JPEG");
    out.push({ page: o.page, asset: await sha256(bytes), ext, bytes, at: boxOf(o) });
  }
  return out;
}

/**
 * Applies a command's answer as one undo step and returns its message. Pages are found again by id and
 * strokes by theirs, because the note may have changed while the plugin ran; anything gone is left alone.
 * Locked and hidden layers are never touched.
 */
export function applyEdits(doc: NoteDoc, given: Given, answer: unknown, mayEdit: boolean): string {
  if (answer === undefined || answer === null) return "";
  const o = obj(answer, "the answer");
  const message = typeof o.message === "string" ? o.message.slice(0, 500) : "";
  const known = [...given.pages.keys()];
  const b = new Budget();

  // Strokes on the pages it was given, for `like`; looked up once each.
  const ink = new Map<string, Stroke | undefined>();
  const brushFrom = (id: string) => {
    if (!ink.has(id)) {
      const at = doc.pageIds.flatMap((p, i) => ([...given.pages.values()].includes(p) ? [i] : []));
      const m = at.map((i) => doc.strokes(i).toArray().find((s) => s.get("id") === id)).find(Boolean);
      ink.set(id, m && fromY(m));
    }
    return ink.get(id);
  };
  // Everything is read, and may throw, before anything is changed.
  const strokes = new Map<number, Stroke[]>();
  for (const v of arr(o.strokes, "strokes", MAX_STROKES)) {
    const page = pageIn((v as Obj | null)?.page, known, given.page);
    const s = b.stroke(v, page === given.page ? given.layer : undefined, brushFrom);
    const on = strokes.get(page);
    if (on) on.push(s);
    else strokes.set(page, [s]);
  }
  const texts = arr(o.texts, "texts", MAX_TEXTS).map((v) => ({ page: pageIn((v as Obj | null)?.page, known, given.page), ...b.textBox(v) }));
  const pictures = (given.added ?? []).map((p) => ({ ...p, page: pageIn(p.page, known, given.page) }));
  const update = new Map<string, { box: Partial<Record<"x" | "y" | "w" | "h", number>>; points?: PluginPoint[]; color?: string; size?: number; text?: string }>();
  for (const v of arr(o.update, "updates", MAX_STROKES)) {
    const u = obj(v, "an update");
    if (typeof u.id !== "string") return fail("an update needs an id");
    const box: Partial<Record<"x" | "y" | "w" | "h", number>> = {};
    for (const k of ["x", "y"] as const) if (u[k] !== undefined) box[k] = num(u[k], k, -FAR, FAR);
    for (const k of ["w", "h"] as const) if (u[k] !== undefined) box[k] = num(u[k], k, 1, FAR);
    update.set(u.id, {
      box,
      ...(u.points === undefined ? {} : { points: b.readPoints(u.points) }),
      ...(u.color === undefined ? {} : { color: color(u.color) }),
      ...(u.size === undefined ? {} : { size: num(u.size, "size", 0.1, 500) }),
      ...(u.text === undefined ? {} : { text: b.text(u.text) }),
    });
  }
  const remove = new Set(arr(o.remove, "removals", MAX_STROKES).filter((id) => typeof id === "string"));
  if (!strokes.size && !texts.length && !pictures.length && !update.size && !remove.size) return message;
  if (!mayEdit) return fail("it tried to change the note, which it has no permission for");

  const now = new Map(doc.pageIds.map((id, i) => [id, i]));
  // New ink goes on the layer being drawn on; if that one is locked or hidden, on the top open one.
  const onto = (page: number, layer?: string) => {
    const free = doc.layers(page).filter((l) => !l.locked && !l.hidden);
    return (free.find((l) => l.id === layer) ?? free.at(-1))?.id;
  };
  for (const index of new Set([...strokes.keys(), ...[...texts, ...pictures].map((t) => t.page)])) {
    const page = now.get(given.pages.get(index)!);
    if (page === undefined) return fail("the page it wrote on is gone");
    if (!onto(page)) return fail("every layer on the page is locked or hidden");
  }
  doc.group(() => {
    for (const [index, id] of given.pages) {
      const page = now.get(id);
      if (page === undefined) continue;
      const layers = doc.layers(page);
      const open = (layer: unknown) => {
        const l = layers.find((x) => x.id === layerOf(layer, layers))!;
        return !l.locked && !l.hidden;
      };
      const gone: string[] = [];
      const rewrite: { id: string; points: number[]; size?: number; shape: null }[] = [];
      for (const m of doc.strokes(page)) {
        const sid = String(m.get("id"));
        if ((!remove.has(sid) && !update.has(sid)) || !open(m.get("layer"))) continue;
        if (remove.has(sid)) {
          gone.push(sid);
          continue;
        }
        const u = update.get(sid)!;
        if (u.color) m.set("color", u.color);
        if (u.points) rewrite.push({ id: sid, points: keepTilt(readPoints(m), u.points), size: u.size, shape: null });
        else if (u.size !== undefined) m.set("size", u.size);
      }
      if (rewrite.length) doc.rewriteStrokes(page, rewrite);
      if (gone.length) doc.deleteStrokes(page, gone);

      const goneItems: string[] = [];
      const patches: { id: string; patch: Partial<Item> }[] = [];
      for (const m of doc.items(page)) {
        const it = readItem(m);
        const image = !!given.pictures && isImage(it);
        if (!(image || isText(it)) || (!remove.has(it.id) && !update.has(it.id)) || (String(it.kind) !== "sticky" && !open(it.layer))) continue;
        if (remove.has(it.id)) {
          goneItems.push(it.id);
          continue;
        }
        const u = update.get(it.id)!;
        if (!isText(it)) {
          // Named by its corner, kept by its middle.
          const { x = it.x - it.w / 2, y = it.y - it.h / 2, w = it.w, h = it.h } = u.box;
          patches.push({ id: it.id, patch: { x: x + w / 2, y: y + h / 2, w, h } });
          continue;
        }
        const patch: Partial<TextItem> = {};
        if (u.text !== undefined) patch.text = u.text;
        if (u.color || u.size !== undefined) patch.style = { ...it.style, ...(u.color ? { color: u.color } : {}), ...(u.size !== undefined ? { size: u.size } : {}) };
        // A text box is as tall as its text; its top edge stays put.
        if (it.kind === "text") {
          patch.h = textHeight(patch.text ?? it.text, patch.style ?? it.style, it.w);
          patch.y = it.y + (patch.h - it.h) / 2;
        }
        patches.push({ id: it.id, patch });
      }
      if (patches.length) doc.updateItems(page, patches);
      if (goneItems.length) doc.deleteItems(page, goneItems);

      const added = strokes.get(index);
      const typed = texts.filter((t) => t.page === index);
      const placed = pictures.filter((p) => p.page === index);
      if (!added && !typed.length && !placed.length) continue;
      const layer = onto(page, index === given.page ? given.layer : undefined);
      for (const { asset, ext, at } of placed) doc.addItem(page, { kind: "image", asset, ext, x: at.x + at.w / 2, y: at.y + at.h / 2, w: at.w, h: at.h, rot: 0, opacity: 1, layer });
      if (added) doc.addStrokes(page, added.map((s) => ({ ...s, layer })));
      for (const t of typed) putText(doc, page, t, layer);
    }
  });
  return message;
}

/** New positions and pressures over a stroke's old tilt and timing, when the points still match one to one. */
function keepTilt(old: number[], points: PluginPoint[]): number[] {
  const same = old.length === points.length * POINT_STRIDE;
  const out = points.flatMap(([x, y, p], i) => {
    const k = i * POINT_STRIDE;
    return same ? [x, y, p, old[k + 3], old[k + 4], old[k + 5]] : [x, y, p, 0, 0, i * 8];
  });
  // A stroke needs two points to leave a mark; one is a dot.
  return points.length === 1 ? [...out, points[0][0] + 0.01, points[0][1], points[0][2], 0, 0, 8] : out;
}

/** A new note from an importer's answer. */
export async function noteFrom(answer: unknown, fallbackTemplate: string): Promise<Imported> {
  const o = obj(answer, "the answer");
  const pages = arr(o.pages, "pages", MAX_PAGES).map((p) => obj(p, "a page"));
  if (!pages.length) return fail("it found no pages");
  const b = new Budget();
  const sized = pages.map((p) => ({
    size: [p.width === undefined ? 794 : num(p.width, "width", 50, 20_000), p.height === undefined ? 1123 : num(p.height, "height", 50, 20_000)] as [number, number],
    template: typeof p.template === "string" ? template(p.template).id : fallbackTemplate,
  }));
  const [w, h] = sized[0].size;
  const doc = NoteDoc.create({ paper: "custom", w, h, template: sized[0].template });
  const files = new Map<string, Uint8Array>();
  for (const [i, p] of pages.entries()) {
    if (i) {
      doc.addPage(i, sized[i].template);
      const y = doc.pages.get(i);
      y.set("w", sized[i].size[0]);
      y.set("h", sized[i].size[1]);
    }
    // Pictures first, so ink and text land on top of them.
    for (const v of arr(p.images, "images", MAX_IMAGES)) {
      const im = obj(v, "an image");
      if (!(await addPicture(doc, files, i, imageBytes(im), boxOf(im)))) return fail("an image isn't a PNG or JPEG");
    }
    const strokes = arr(p.strokes, "strokes", MAX_STROKES).map((s) => b.stroke(s));
    if (strokes.length) doc.addStrokes(i, strokes);
    for (const t of arr(p.texts, "texts", MAX_TEXTS)) {
      putText(doc, i, b.textBox(t));
    }
  }
  doc.undo.clear();
  return { doc, files, notice: typeof o.message === "string" ? o.message.slice(0, 500) : undefined };
}

/** An exporter's answer as file bytes. */
export function fileFrom(answer: unknown): Uint8Array {
  if (typeof answer === "string") return new TextEncoder().encode(answer);
  if (answer instanceof Uint8Array) return answer;
  if (answer instanceof ArrayBuffer) return new Uint8Array(answer);
  return fail("it must return text or bytes");
}
