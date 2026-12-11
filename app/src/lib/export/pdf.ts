/**
 * PDF export in three modes:
 *  - strata: the source pages as they are, ink as annotations (Ink with a vector appearance,
 *    Stamp for textured strokes), highlights, live form values, and the note attached so
 *    Strata can reopen it for editing;
 *  - universal: the same pages with everything drawn into the page content, forms flattened;
 *  - redact: every page one flat picture in a brand-new document, nothing else carried over.
 * `preparePdf` (main thread: pdf.js, WebGL pictures) produces a plain job; `assemblePdf`
 * (pdf-lib, run in a worker) turns it into bytes.
 */
import { itemAssets, itemCorners, type Item, type TextStyle } from "../doc/items";
import { cssFont } from "../items/textlayout";
import { covers, type Font } from "../items/fonts";
import { kindOf, shownSize, type PdfEnv } from "../items/kinds";
import { objectsFor } from "./objects";
import {
  BlendMode,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFString,
  StandardFonts,
  clip,
  concatTransformationMatrix,
  endPath,
  rectangle,
  degrees,
  drawImage,
  drawSvgPath,
  drawText,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  type PDFPage,
  type PDFRef,
} from "pdf-lib";
import { readBg, assetName } from "../doc/background";
import { layerOf } from "../doc/layers";
import { readMarks } from "../doc/marks";
import { fromY, noteAssets, type NoteDoc } from "../doc/note";
import { pageSizeOf } from "../doc/paper";
import { ruleColor, template, type Template } from "../doc/templates";
import { POINT_STRIDE } from "../ink/stroke";
import { pageFields } from "../pdf/forms";
import { openPdf, PT } from "../pdf/pdfjs";
import { TILE, textureOf, texturePng } from "../doc/textures";
import { strokeOutline } from "./outline";

export type PdfMode = "strata" | "universal" | "redact";

export interface PdfOpts {
  dpi?: 150 | 300 | 600;
  title: string;
}

export interface PictureReq {
  doc: NoteDoc;
  files: Map<string, Uint8Array>;
  page: number;
  dpi: number;
  /** Paper, background, form values and highlights under the ink. */
  background: boolean;
  /** Only these strokes (and no objects); undefined: everything. */
  ids?: string[];
  /** Highlights in the picture (with `background`); default true. */
  marks?: boolean;
  /** Crop to this page-local box. */
  clip?: [number, number, number, number];
  kind: "png" | "jpg";
}
export interface Picture {
  kind: "png" | "jpg";
  bytes: Uint8Array;
}
export interface PdfDeps {
  picture(req: PictureReq): Promise<Picture>;
  /** An object painted on its own (kinds with no vector form). */
  itemPicture?(it: Item): Promise<Picture>;
  /** Width of one line of text, world units. */
  measure?(text: string, style: TextStyle): number;
  /** A bundled font face's file. */
  font?(font: Font, bold: boolean, italic: boolean): Promise<Uint8Array>;
}

/** Where an object sits: page-local world units, centre and turn, as on the page. */
interface Placed {
  id: string;
  /** Layer position, bottom 0; Infinity for sticky notes (above every layer). */
  layerIndex: number;
  x: number;
  y: number;
  w: number;
  h: number;
  rot: number;
  opacity: number;
  /** What a Strata PDF annotation says about the object. */
  meta: { kind: string; text?: string; color?: string; open?: boolean };
}
/** An object as the PDF builder draws it. */
export type JobObject =
  | (Placed & { kind: "text"; lines: string[]; style: TextStyle; fontKey: string; font: Uint8Array })
  | (Placed & { kind: "image"; asset: string; ext: "png" | "jpg"; crop?: [number, number, number, number] })
  | (Placed & { kind: "picture"; picture: Picture });

/** Objects with no vector form are embedded at this many px per world unit. */
export const ITEM_PICTURE_SCALE = 300 / 96;

/** Highlight opacity, as on screen. */
const MARK_ALPHA = 0.35;
/** Textured strokes become pictures at this dpi. */
const STROKE_DPI = 200;

type Value = string | boolean;
interface JobStroke {
  id: string;
  layerIndex: number;
  color: string;
  opacity: number;
  multiply: boolean;
  width: number;
  /** SVG path, page-local world units (strokeOutline). */
  outline?: string;
  /** Centre line, page-local world units, x y pairs. */
  ink: number[];
  picture?: Picture & { rect: [number, number, number, number] };
}
interface JobField {
  rect: [number, number, number, number];
  type: string;
  value: Value;
  exportValue?: string;
  multiline?: boolean;
}
export interface JobPage {
  /** Shown size, PDF points. */
  size: [number, number];
  /** Redact: the whole page as one picture. */
  picture?: Picture;
  src?: { asset: string; index: number; rotate: number };
  image?: { asset: string; rotate: number };
  paper?: string;
  /** Paper texture: its tile PNG is `images["texture:<id>"]`, repeated every `tile` points. */
  texture?: { asset: string; tile: number };
  ruling?: { lines: string; dots: string; color: string };
  strokes: JobStroke[];
  objects: JobObject[];
  marks: { id: string; quads: number[]; color: string; text: string }[];
  /** Values for the source PDF's live fields (first copy of a source page). */
  values?: Record<string, Value>;
  /** Values drawn as text (later copies of a source page: their widgets are dropped). */
  drawn?: JobField[];
}
export interface PdfJob {
  mode: PdfMode;
  title: string;
  pages: JobPage[];
  sources: Record<string, Uint8Array>;
  images: Record<string, Uint8Array>;
  attachments: { name: string; bytes: Uint8Array; mime: string }[];
}

export async function buildPdf(doc: NoteDoc, files: Map<string, Uint8Array>, mode: PdfMode, opts: PdfOpts, deps: PdfDeps = defaultDeps): Promise<Uint8Array> {
  const job = await preparePdf(doc, files, mode, opts, deps);
  if (typeof Worker === "undefined" || typeof document === "undefined") return assemblePdf(job);
  const w = new Worker(new URL("./pdf.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<Uint8Array>((resolve, reject) => {
      w.onmessage = (e: MessageEvent<{ bytes?: Uint8Array; error?: string }>) => (e.data.bytes ? resolve(e.data.bytes) : reject(new Error(e.data.error)));
      w.onerror = (e) => reject(new Error(e.message));
      w.postMessage(job);
    });
  } finally {
    w.terminate();
  }
}

/** Lets the UI breathe between pages (GL pictures are heavy). */
const idle = () => new Promise<void>((r) => (typeof requestIdleCallback === "function" ? requestIdleCallback(() => r(), { timeout: 50 }) : setTimeout(r, 0)));

export async function preparePdf(doc: NoteDoc, files: Map<string, Uint8Array>, mode: PdfMode, opts: PdfOpts, deps: PdfDeps): Promise<PdfJob> {
  const job: PdfJob = { mode, title: opts.title, pages: [], sources: {}, images: {}, attachments: [] };
  const setup = doc.setup;
  const seen = new Set<string>();
  const fieldCache = new Map<string, Awaited<ReturnType<typeof pageFields>>>();
  for (let i = 0; i < doc.pages.length; i++) {
    if (i) await idle();
    const y = doc.pages.get(i);
    const [w, h] = pageSizeOf(setup, y);
    const jp: JobPage = { size: [w / PT, h / PT], strokes: [], objects: [], marks: [] };
    job.pages.push(jp);
    if (mode === "redact") {
      jp.picture = await deps.picture({ doc, files, page: i, dpi: opts.dpi ?? 300, background: true, kind: "jpg" });
      continue;
    }
    const bg = readBg(y);
    const rotate = Number(y.get("rotate")) || 0;
    const fieldVals = ((y.get("fields") as { toJSON(): Record<string, Value> } | undefined)?.toJSON() ?? {}) as Record<string, Value>;
    if (bg?.kind === "pdf" && files.has(assetName(bg))) {
      const bytes = files.get(assetName(bg))!;
      if (await encrypted(bytes)) {
        // pdf-lib can't copy encrypted pages: the page (and its form values) goes in as a picture.
        jp.image = { asset: `pic:${i}`, rotate: 0 };
        const pic = await deps.picture({ doc, files, page: i, dpi: opts.dpi ?? 300, background: true, ids: [], kind: "png" });
        job.images[jp.image.asset] = pic.bytes;
      } else {
        job.sources[bg.asset] = bytes;
        jp.src = { asset: bg.asset, index: bg.index, rotate };
        const key = `${bg.asset}:${bg.index}`;
        if (!seen.has(key)) {
          seen.add(key);
          jp.values = fieldVals;
        } else if (Object.keys(fieldVals).length) {
          let fields = fieldCache.get(`${key}:${rotate}`);
          if (!fields) {
            const pdf = await openPdf(bytes.slice());
            fields = await pageFields(await pdf.getPage(bg.index + 1), rotate);
            await pdf.loadingTask.destroy();
            fieldCache.set(`${key}:${rotate}`, fields);
          }
          jp.drawn = fields.filter((f) => fieldVals[f.name] !== undefined).map((f) => ({ rect: f.rect, type: f.type, value: fieldVals[f.name], exportValue: f.exportValue, multiline: f.multiline }));
        }
      }
    } else {
      jp.paper = setup.color;
      if (setup.texture && textureOf(setup.texture)) {
        const asset = `texture:${setup.texture}`;
        job.images[asset] ??= await texturePng(setup.texture);
        jp.texture = { asset, tile: TILE / PT };
      }
      if (bg?.kind === "image" && files.has(assetName(bg))) {
        jp.image = { asset: bg.asset, rotate };
        job.images[bg.asset] = files.get(assetName(bg))!;
      }
      jp.ruling = ruling(template(y.get("template") as string | undefined), w, h, setup.color);
    }
    const layers = doc.layers(i);
    for (const m of doc.strokes(i).toArray()) {
      const s = fromY(m);
      const layer = layers.find((l) => l.id === layerOf(s.layer, layers));
      if (!layer || layer.hidden || s.def.eraser) continue;
      const ink: number[] = [];
      for (let k = 0; k < s.points.length; k += POINT_STRIDE) ink.push(s.points[k], s.points[k + 1]);
      const js: JobStroke = {
        id: s.id,
        layerIndex: layers.indexOf(layer),
        color: s.color,
        opacity: s.def.opacity * (s.opacity ?? 1) * layer.opacity,
        multiply: s.def.blend === "multiply",
        width: s.size,
        ink,
      };
      const outline = strokeOutline(s, s.def);
      if (outline) js.outline = outline;
      else {
        const pad = s.size;
        const b = s.bbox;
        const clip: [number, number, number, number] = [b[0] - pad, b[1] - pad, b[2] - b[0] + 2 * pad, b[3] - b[1] + 2 * pad];
        js.picture = { ...(await deps.picture({ doc, files, page: i, dpi: STROKE_DPI, background: false, ids: [s.id], clip, kind: "png" })), rect: clip };
        js.opacity = layer.opacity * (s.opacity ?? 1); // the picture already carries the brush's own opacity
      }
      jp.strokes.push(js);
    }
    jp.marks = readMarks(y);
    jp.objects = await jobObjects(doc, files, i, deps, job);
  }
  if (mode === "strata") {
    job.attachments.push({ name: "strata.yjs", bytes: doc.encode(), mime: "application/octet-stream" });
    job.attachments.push({ name: "strata.json", bytes: new TextEncoder().encode(JSON.stringify({ v: 1, pages: doc.pages.length, app: "Strata" })), mime: "application/json" });
    const names = new Set(noteAssets(doc.ydoc).map((sha) => `assets/${sha}.png`));
    for (let i = 0; i < doc.pages.length; i++) for (const m of doc.items(i)) for (const n of itemAssets(m)) names.add(n);
    for (const name of names) {
      const b = files.get(name);
      if (b) job.attachments.push({ name: name.replace(/^assets\//, "strata-assets/"), bytes: b, mime: name.endsWith(".jpg") ? "image/jpeg" : "image/png" });
    }
  }
  return job;
}

/** The page's shown objects, each in its vector form or else as a picture of its painting. */
async function jobObjects(doc: NoteDoc, files: Map<string, Uint8Array>, page: number, deps: PdfDeps, job: PdfJob): Promise<JobObject[]> {
  const layers = doc.layers(page);
  const objs = objectsFor(doc, page, {});
  const env: PdfEnv = {
    measure: (t, st) => (deps.measure ?? defaultDeps.measure!)(t, st),
    font: (f, b, it) => (deps.font ?? defaultDeps.font!)(f, b, it),
    covers: (f, t) => covers(f, t, (ff, b, it) => (deps.font ?? defaultDeps.font!)(ff, b, it)),
  };
  const out: JobObject[] = [];
  const all = [...layers.flatMap((l, li) => (objs.byLayer.get(l.id) ?? []).map((it) => [it, li] as const)), ...objs.top.map((it) => [it, Infinity] as const)];
  for (const [it, li] of all) {
    const [w, h] = shownSize(it);
    const layerOpacity = Number.isFinite(li) ? layers[li].opacity : 1;
    const t = it as Item & { text?: string; color?: string; open?: boolean };
    const meta = { kind: it.kind, ...(typeof t.text === "string" ? { text: t.text } : {}), ...(it.kind === "sticky" ? { color: t.color, open: !!t.open } : {}) };
    const base = { id: it.id, layerIndex: li, x: it.x, y: it.y, w, h, rot: it.rot, opacity: it.opacity * layerOpacity, meta };
    const o = await kindOf(it).pdf?.(it, env);
    if (o?.kind === "image") {
      const b = files.get(`assets/${o.asset}.${o.ext}`);
      if (!b) continue;
      job.images[o.asset] = b;
    }
    out.push(o ? ({ ...o, ...base } as JobObject) : { ...base, kind: "picture", picture: await (deps.itemPicture ?? defaultDeps.itemPicture!)(it) });
  }
  return out;
}

async function encrypted(bytes: Uint8Array): Promise<boolean> {
  try {
    return (await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })).isEncrypted;
  } catch {
    return true;
  }
}

/** Template ruling as SVG paths in page-local world units (the page shader's features). */
export function ruling(t: Template, w: number, h: number, paper: string): JobPage["ruling"] {
  let lines = "";
  let dots = "";
  const hl = (y: number, x0 = 0, x1 = w) => (lines += `M${x0} ${y}L${x1} ${y}`);
  if (t.rule) for (let y = t.rule.top; y <= h - (t.footer ?? 0); y += t.rule.every) hl(y);
  if (t.grid) {
    for (let y = 0; y <= h; y += t.grid) hl(y);
    for (let x = 0; x <= w; x += t.grid) lines += `M${x} 0L${x} ${h}`;
  }
  if (t.dots) for (let y = t.dots; y < h; y += t.dots) for (let x = t.dots; x < w; x += t.dots) dots += `M${x} ${y}L${x + 0.01} ${y}`;
  if (t.margin) lines += `M${t.margin} 0L${t.margin} ${h - (t.footer ?? 0)}`;
  if (t.footer) hl(h - t.footer);
  if (t.staff) for (let y = t.staff.top; y + 4 * t.staff.gap <= h; y += t.staff.every) for (let k = 0; k < 5; k++) hl(y + k * t.staff.gap, 48, w - 48);
  if (!lines && !dots) return undefined;
  // The shader draws rules at 60% over the paper: mix them here instead of using transparency.
  const mix = (a: string, b: string, k: number) => {
    const p = (s: string, o: number) => parseInt(s.slice(1 + o, 3 + o), 16);
    return "#" + [0, 2, 4].map((o) => Math.round(p(a, o) * (1 - k) + p(b, o) * k).toString(16).padStart(2, "0")).join("");
  };
  return { lines, dots, color: mix(paper, ruleColor(paper), 0.6) };
}

// ---------------------------------------------------------------- pdf-lib side (worker-safe)

const color = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255] as const;
};
const pdfColor = (hex: string) => rgb(...color(hex));
/** A highlight's colour after its 35% mix over white: multiplied, it tints like the screen. */
const markColor = (hex: string) => rgb(...(color(hex).map((c) => 1 - MARK_ALPHA + MARK_ALPHA * c) as [number, number, number]));

type M6 = [number, number, number, number, number, number];
/**
 * Shown-page coordinates (PDF points, y up, origin bottom-left as displayed) to the source
 * page's user space, for a page shown at `rotate` degrees with media box `b`.
 */
function shownToUser(rotate: number, b: { x: number; y: number; width: number; height: number }): M6 {
  const [x0, y0, x1, y1] = [b.x, b.y, b.x + b.width, b.y + b.height];
  switch (rotate) {
    case 90:
      return [0, 1, -1, 0, x1, y0];
    case 180:
      return [-1, 0, 0, -1, x1, y1];
    case 270:
      return [0, -1, 1, 0, x0, y1];
    default:
      return [1, 0, 0, 1, x0, y0];
  }
}
const apply = (m: M6, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export async function assemblePdf(job: PdfJob): Promise<Uint8Array> {
  const out = await PDFDocument.create({ updateMetadata: false });
  const textures: Record<string, PDFImage> = {};
  out.setProducer("Strata");
  if (job.mode !== "redact") out.setTitle(job.title);
  const srcs = new Map<string, PDFDocument>();
  let font: Awaited<ReturnType<PDFDocument["embedFont"]>> | null = null;
  const form = job.mode === "redact" ? null : out.getForm();
  const values: Record<string, Value> = {};
  const fonts = new Map<string, PDFFont>();

  for (const jp of job.pages) {
    const [W, H] = jp.size;
    if (jp.picture) {
      const page = out.addPage([W, H]);
      const img = jp.picture.kind === "png" ? await out.embedPng(jp.picture.bytes) : await out.embedJpg(jp.picture.bytes);
      page.drawImage(img, { x: 0, y: 0, width: W, height: H });
      continue;
    }
    let page: PDFPage;
    let m: M6 = [1, 0, 0, 1, 0, 0];
    if (jp.src) {
      let src = srcs.get(jp.src.asset);
      if (!src) srcs.set(jp.src.asset, (src = await PDFDocument.load(job.sources[jp.src.asset], { updateMetadata: false })));
      const [copy] = await out.copyPages(src, [jp.src.index]);
      page = out.addPage(copy);
      page.setRotation(degrees(jp.src.rotate));
      m = shownToUser(jp.src.rotate, page.getMediaBox());
      if (jp.values) {
        adoptFields(out, page);
        Object.assign(values, jp.values);
      } else dropWidgets(page);
    } else {
      page = out.addPage([W, H]);
      page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: pdfColor(jp.paper ?? "#ffffff") });
      if (jp.texture) {
        const tile = (textures[jp.texture.asset] ??= await out.embedPng(job.images[jp.texture.asset]));
        const t = jp.texture.tile;
        // Rows from the top, as on screen; the page box clips the last row and column.
        for (let y = H; y > 0; y -= t) for (let x = 0; x < W; x += t) page.drawImage(tile, { x, y: y - t, width: t, height: t });
      }
      if (jp.image) {
        const bytes = job.images[jp.image.asset];
        const img = bytes[0] === 0xff && bytes[1] === 0xd8 ? await out.embedJpg(bytes) : await out.embedPng(bytes);
        const r = jp.image.rotate;
        const at = { 0: [0, 0, W, H], 90: [0, H, H, W], 180: [W, H, W, H], 270: [W, 0, H, W] }[r as 0 | 90 | 180 | 270] ?? [0, 0, W, H];
        page.drawImage(img, { x: at[0], y: at[1], width: at[2], height: at[3], rotate: degrees(-r) });
      }
      if (jp.ruling) {
        const c = pdfColor(jp.ruling.color);
        const o = { x: 0, y: H, scale: 1 / PT, borderColor: c, borderWidth: 1 };
        if (jp.ruling.lines) page.drawSvgPath(jp.ruling.lines, o);
        if (jp.ruling.dots) page.drawSvgPath(jp.ruling.dots, { ...o, borderWidth: 2.4, borderLineCap: 1 });
      }
    }
    const shown = { x: 0, y: H, scale: 1 / PT };
    if (jp.drawn?.length) {
      font ??= await out.embedFont(StandardFonts.Helvetica);
      inShown(page, m, () => drawFields(page, font!, jp.drawn!, H));
    }

    if (job.mode === "universal") {
      inShown(page, m, () => {
        for (const mk of jp.marks)
          for (let k = 0; k + 7 < mk.quads.length; k += 8) page.drawSvgPath(quadPath(mk.quads.slice(k, k + 8)), { ...shown, color: markColor(mk.color), blendMode: BlendMode.Multiply });
      });
      // Layer by layer: its objects under its ink; sticky notes (Infinity) last.
      const levels = [...new Set([...jp.strokes.map((s) => s.layerIndex), ...jp.objects.map((o) => o.layerIndex)])].sort((a, b) => a - b);
      for (const li of levels) {
        for (const o of jp.objects) if (o.layerIndex === li) await drawObject(out, page, m, o, H, job, fonts);
        for (const s of jp.strokes) if (s.layerIndex === li) await drawStroke(out, page, m, s, H);
      }
      continue;
    }
    // strata: annotations, objects under their layer's ink as on screen
    for (const mk of jp.marks) addHighlight(out, page, m, mk, H);
    const levels = [...new Set([...jp.strokes.map((s) => s.layerIndex), ...jp.objects.map((o) => o.layerIndex)])].sort((a, b) => a - b);
    for (const li of levels) {
      for (const o of jp.objects) if (o.layerIndex === li) await addObject(out, page, m, o, H, job, fonts);
      for (const s of jp.strokes) if (s.layerIndex === li) await addInk(out, page, m, s, H);
    }
  }

  if (form) {
    for (const [name, v] of Object.entries(values)) setValue(form, name, v);
    if (job.mode === "universal") {
      form.flatten();
      // pdf-lib 1.17's removeField unlinks the appearance ref, not the widget, then deletes the
      // widget: drop the dangling entries it leaves in /Annots.
      for (const p of out.getPages()) {
        const a = p.node.Annots();
        if (a) for (let i = a.size() - 1; i >= 0; i--) if (!out.context.lookup(a.get(i))) a.remove(i);
      }
    }
  }
  for (const a of job.attachments) await out.attach(a.bytes, a.name, { mimeType: a.mime });
  return out.save();
}

/** Runs `fn` with page-local shown coordinates mapped onto the page's user space. */
function inShown(page: PDFPage, m: M6, fn: () => void) {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m));
  fn();
  page.pushOperators(popGraphicsState());
}

/** Object-local text space (x right, y up from the box's top-left) -> page-local shown space in points. */
function objMatrix(o: { x: number; y: number; w: number; h: number; rot: number }, H: number): M6 {
  const a = (o.rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const ex = o.x - (o.w / 2) * c + (o.h / 2) * s;
  const ey = o.y - (o.w / 2) * s - (o.h / 2) * c;
  return [c / PT, -s / PT, s / PT, c / PT, ex / PT, H - ey / PT].map((v) => +v.toFixed(6)) as M6;
}

async function drawObject(out: PDFDocument, page: PDFPage, m: M6, o: JobObject, H: number, job: PdfJob, fonts: Map<string, PDFFont>) {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m), concatTransformationMatrix(...objMatrix(o, H)));
  if (o.kind === "text") {
    const font = await embedFor(out, o, fonts);
    const { size, align, color: c } = o.style;
    const lh = 1.3 * size;
    o.lines.forEach((line, i) => {
      if (!line) return;
      const lw = font.widthOfTextAtSize(line, size);
      const x = align === "center" ? (o.w - lw) / 2 : align === "right" ? o.w - lw : 0;
      page.drawText(line, { x, y: -(i * lh + (lh - size) / 2 + size * 0.8), size, font, color: pdfColor(c), opacity: o.opacity });
    });
  } else if (o.kind === "image") {
    const bytes = job.images[o.asset];
    const img = o.ext === "jpg" ? await out.embedJpg(bytes) : await out.embedPng(bytes);
    const [cx, cy, cw, ch] = o.crop ?? [0, 0, 1, 1];
    const W = o.w / cw, Hf = o.h / ch;
    page.pushOperators(rectangle(0, -o.h, o.w, o.h), clip(), endPath());
    page.drawImage(img, { x: -cx * W, y: cy * Hf - Hf, width: W, height: Hf, opacity: o.opacity });
  } else {
    const img = o.picture.kind === "jpg" ? await out.embedJpg(o.picture.bytes) : await out.embedPng(o.picture.bytes);
    page.drawImage(img, { x: 0, y: -o.h, width: o.w, height: o.h, opacity: o.opacity });
  }
  page.pushOperators(popGraphicsState());
}

async function embedFor(out: PDFDocument, o: Extract<JobObject, { kind: "text" }>, fonts: Map<string, PDFFont>): Promise<PDFFont> {
  let font = fonts.get(o.fontKey);
  if (!font) {
    if (!fonts.size) out.registerFontkit((await import("@pdf-lib/fontkit")).default);
    fonts.set(o.fontKey, (font = await out.embedFont(o.font, { subset: true })));
  }
  return font;
}

const NO_TURN = { rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) };

/** An object's annotation appearance: the same drawing as Universal PDF, as a form XObject over its Rect. */
async function objectAppearance(out: PDFDocument, o: JobObject, m: M6, H: number, job: PdfJob, fonts: Map<string, PDFFont>): Promise<{ ap: PDFRef; rect: number[] }> {
  const corners = itemCorners(o);
  const rect = userRect(m, H, corners.map((c) => c[0]), corners.map((c) => c[1]));
  const gs = o.opacity < 1 ? "GS0" : undefined;
  const res: Record<string, unknown> = gs ? { ExtGState: { GS0: { Type: "ExtGState", CA: o.opacity, ca: o.opacity } } } : {};
  const ops = [pushGraphicsState(), concatTransformationMatrix(...objMatrix(o, H))];
  if (o.kind === "text") {
    const font = await embedFor(out, o, fonts);
    res.Font = { F0: font.ref };
    const { size, align, color: c } = o.style;
    const lh = 1.3 * size;
    o.lines.forEach((line, i) => {
      if (!line) return;
      const lw = font.widthOfTextAtSize(line, size);
      const x = align === "center" ? (o.w - lw) / 2 : align === "right" ? o.w - lw : 0;
      ops.push(...drawText(font.encodeText(line), { ...NO_TURN, x, y: -(i * lh + (lh - size) / 2 + size * 0.8), size, font: "F0", color: pdfColor(c), graphicsState: gs }));
    });
  } else {
    const bytes = o.kind === "image" ? job.images[o.asset] : o.picture.bytes;
    const jpg = o.kind === "image" ? o.ext === "jpg" : o.picture.kind === "jpg";
    const img = jpg ? await out.embedJpg(bytes) : await out.embedPng(bytes);
    res.XObject = { Im0: img.ref };
    if (o.kind === "image") {
      const [cx, cy, cw, ch] = o.crop ?? [0, 0, 1, 1];
      const W = o.w / cw, Hf = o.h / ch;
      ops.push(rectangle(0, -o.h, o.w, o.h), clip(), endPath(), ...drawImage("Im0", { ...NO_TURN, x: -cx * W, y: cy * Hf - Hf, width: W, height: Hf, graphicsState: gs }));
    } else ops.push(...drawImage("Im0", { ...NO_TURN, x: 0, y: -o.h, width: o.w, height: o.h, graphicsState: gs }));
  }
  ops.push(popGraphicsState());
  return { ap: appearance(out, rect, m, ops as never, res), rect };
}

/** An object as a Strata annotation tagged strata:item:<id>: text boxes /FreeText, sticky notes /Text, the rest /Stamp. */
async function addObject(out: PDFDocument, page: PDFPage, m: M6, o: JobObject, H: number, job: PdfJob, fonts: Map<string, PDFFont>) {
  const ctx = out.context;
  const { ap, rect } = await objectAppearance(out, o, m, H, job, fonts);
  const base = { Type: "Annot", Rect: rect, NM: PDFString.of(`strata:item:${o.id}`), F: 4, AP: { N: ap }, ...(o.meta.text !== undefined ? { Contents: PDFHexString.fromText(o.meta.text) } : {}) };
  const kind = o.meta.kind;
  const annot =
    kind === "text"
      ? { ...base, Subtype: "FreeText", DA: PDFString.of("/Helv 12 Tf 0 g") }
      : kind === "sticky"
        ? { ...base, Subtype: "Text", Name: "Comment", Open: !!o.meta.open, C: [...color(o.meta.color ?? "#FFE58A")] }
        : { ...base, Subtype: "Stamp", Name: "Strata" };
  page.node.addAnnot(ctx.register(ctx.obj(annot as never)));
}

const quadPath = (q: number[]) => `M${q[0]} ${q[1]}L${q[2]} ${q[3]}L${q[6]} ${q[7]}L${q[4]} ${q[5]}Z`;

async function drawStroke(out: PDFDocument, page: PDFPage, m: M6, s: JobStroke, H: number) {
  const blendMode = s.multiply ? BlendMode.Multiply : undefined;
  if (s.outline) {
    inShown(page, m, () => page.drawSvgPath(s.outline!, { x: 0, y: H, scale: 1 / PT, color: pdfColor(s.color), opacity: s.opacity, blendMode }));
  } else if (s.picture) {
    const img = await out.embedPng(s.picture.bytes);
    const [x, y, w, h] = s.picture.rect;
    inShown(page, m, () => page.drawImage(img, { x: x / PT, y: H - (y + h) / PT, width: w / PT, height: h / PT, opacity: s.opacity, blendMode }));
  }
}

/** Page-local world point -> user space. */
const toUser = (m: M6, H: number, x: number, y: number) => apply(m, x / PT, H - y / PT);

function userRect(m: M6, H: number, xs: number[], ys: number[], pad = 0): number[] {
  const pts = xs.flatMap((x) => ys.map((y) => toUser(m, H, x, y)));
  const ux = pts.map((p) => p[0]), uy = pts.map((p) => p[1]);
  return [Math.min(...ux) - pad, Math.min(...uy) - pad, Math.max(...ux) + pad, Math.max(...uy) + pad];
}

/** An appearance stream drawing `ops` in shown coordinates, its BBox the annotation's Rect. */
function appearance(out: PDFDocument, rect: number[], m: M6, ops: ReturnType<typeof drawSvgPath>, resources?: Record<string, unknown>): PDFRef {
  const ctx = out.context;
  const stream = ctx.formXObject([pushGraphicsState(), concatTransformationMatrix(...m), ...ops, popGraphicsState()], {
    BBox: ctx.obj(rect),
    ...(resources ? { Resources: ctx.obj(resources as never) } : {}),
  });
  return ctx.register(stream);
}

const MULTIPLY = { ExtGState: { GS0: { Type: "ExtGState", BM: "Multiply" } } };

async function addInk(out: PDFDocument, page: PDFPage, m: M6, s: JobStroke, H: number) {
  const ctx = out.context;
  const xs = s.ink.filter((_, k) => k % 2 === 0), ys = s.ink.filter((_, k) => k % 2 === 1);
  const rect = userRect(m, H, [Math.min(...xs), Math.max(...xs)], [Math.min(...ys), Math.max(...ys)], s.width / PT + 2);
  const nm = PDFString.of(`strata:${s.id}`);
  const base = { Type: "Annot", Rect: rect, NM: nm, F: 4, C: [...color(s.color)], CA: s.opacity };
  let annot;
  if (s.outline) {
    const ops = drawSvgPath(s.outline, { x: 0, y: H, scale: 1 / PT, color: pdfColor(s.color), borderColor: undefined, borderWidth: 0, graphicsState: s.multiply ? "GS0" : undefined });
    const inkList = [s.ink.flatMap((v, k) => (k % 2 ? [] : toUser(m, H, v, s.ink[k + 1])))];
    annot = ctx.obj({ ...base, Subtype: "Ink", InkList: inkList, BS: { W: s.width / PT }, AP: { N: appearance(out, rect, m, ops, s.multiply ? MULTIPLY : undefined) } } as never);
  } else {
    const img = await out.embedPng(s.picture!.bytes);
    const [x, y, w, h] = s.picture!.rect;
    const ops = [...(s.multiply ? [setGs("GS0")] : []), ...drawImage("Im0", { x: x / PT, y: H - (y + h) / PT, width: w / PT, height: h / PT, rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0) })];
    const res = { XObject: { Im0: img.ref }, ...(s.multiply ? MULTIPLY : {}) };
    annot = ctx.obj({ ...base, Subtype: "Stamp", Name: "Strata", AP: { N: appearance(out, userRect(m, H, [x, x + w], [y, y + h]), m, ops as never, res) } } as never);
  }
  page.node.addAnnot(ctx.register(annot));
}

function addHighlight(out: PDFDocument, page: PDFPage, m: M6, mk: JobPage["marks"][number], H: number) {
  const ctx = out.context;
  const q = mk.quads;
  const user = q.flatMap((v, k) => (k % 2 ? [] : toUser(m, H, v, q[k + 1])));
  const xs = q.filter((_, k) => k % 2 === 0), ys = q.filter((_, k) => k % 2 === 1);
  const rect = userRect(m, H, [Math.min(...xs), Math.max(...xs)], [Math.min(...ys), Math.max(...ys)]);
  const ops = [];
  for (let k = 0; k + 7 < q.length; k += 8) ops.push(...drawSvgPath(quadPath(q.slice(k, k + 8)), { x: 0, y: H, scale: 1 / PT, color: markColor(mk.color), borderColor: undefined, borderWidth: 0, graphicsState: "GS0" }));
  const annot = ctx.obj({
    Type: "Annot",
    Subtype: "Highlight",
    Rect: rect,
    NM: PDFString.of(`strata:mark:${mk.id}`),
    F: 4,
    C: [...color(mk.color)],
    CA: 1,
    QuadPoints: user,
    Contents: PDFHexString.fromText(mk.text),
    AP: { N: appearance(out, rect, m, ops, MULTIPLY) },
  } as never);
  page.node.addAnnot(ctx.register(annot));
}

import { setGraphicsState as setGs } from "pdf-lib";
import type { PDFDict, PDFForm, PDFFont, PDFImage } from "pdf-lib";

/** Registers a copied page's widgets' fields with the new document's form. */
function adoptFields(out: PDFDocument, page: PDFPage) {
  const acro = out.getForm().acroForm;
  const have = new Set(acro.getAllFields().map(([, ref]) => ref.toString()));
  for (const ref of page.node.Annots()?.asArray() ?? []) {
    let dict = out.context.lookup(ref) as PDFDict | undefined;
    let top = ref as PDFRef;
    if (dict?.get(PDFName.of("Subtype"))?.toString() !== "/Widget") continue;
    // Copied widgets still name the source page; flatten() finds pages through /P.
    dict.set(PDFName.of("P"), page.ref);
    for (let parent = dict.get(PDFName.of("Parent")); parent; parent = dict?.get(PDFName.of("Parent"))) {
      top = parent as PDFRef;
      dict = out.context.lookup(parent) as PDFDict;
    }
    if (!have.has(top.toString())) {
      have.add(top.toString());
      acro.addField(top);
    }
  }
}

function dropWidgets(page: PDFPage) {
  const annots = page.node.Annots();
  if (!annots) return;
  for (let i = annots.size() - 1; i >= 0; i--) {
    const d = page.node.context.lookup(annots.get(i)) as PDFDict | undefined;
    if (d?.get(PDFName.of("Subtype"))?.toString() === "/Widget") annots.remove(i);
  }
}

function setValue(form: PDFForm, name: string, v: Value) {
  try {
    const f = form.getField(name);
    const kind = f.constructor.name;
    if (kind === "PDFTextField") (f as ReturnType<PDFForm["getTextField"]>).setText(String(v));
    else if (kind === "PDFCheckBox") (v === true ? (f as ReturnType<PDFForm["getCheckBox"]>).check() : (f as ReturnType<PDFForm["getCheckBox"]>).uncheck());
    else if (kind === "PDFRadioGroup" && typeof v === "string" && v) (f as ReturnType<PDFForm["getRadioGroup"]>).select(v);
    else if (kind === "PDFDropdown" && typeof v === "string" && v) (f as ReturnType<PDFForm["getDropdown"]>).select(v);
    else if (kind === "PDFOptionList" && typeof v === "string" && v) (f as ReturnType<PDFForm["getOptionList"]>).select(v);
  } catch {
    // A value the field won't take (renamed option, missing field): leave the PDF's own.
  }
}

/** Field values on later copies of a page, drawn as plain text and marks (shown coordinates). */
function drawFields(page: PDFPage, font: PDFFont, fields: JobField[], H: number) {
  const black = rgb(0, 0, 0);
  for (const f of fields) {
    const [x, y, w, h] = f.rect.map((v) => v / PT);
    const top = H - y;
    if ((f.type === "text" || f.type === "choice") && typeof f.value === "string" && f.value) {
      const size = Math.max(4.5, Math.min(h * 0.62, 12));
      const lines = f.multiline ? f.value.split("\n") : [f.value];
      lines.forEach((line, i) => page.drawText(line, { x: x + 1.5, y: top - (f.multiline ? size * (0.95 + i * 1.15) : h / 2 + size * 0.35), size, font, color: black, maxWidth: w - 3 }));
    } else if (f.type === "checkbox" && f.value === true) {
      page.drawSvgPath(`M${x + w * 0.2} ${top - h * 0.55}L${x + w * 0.42} ${top - h * 0.78}L${x + w * 0.8} ${top - h * 0.25}`, { x: 0, y: 0, scale: 1, borderColor: black, borderWidth: Math.max(0.75, h * 0.12) });
    } else if (f.type === "radio" && f.value === f.exportValue) {
      page.drawCircle({ x: x + w / 2, y: top - h / 2, size: Math.min(w, h) * 0.28, color: black });
    }
  }
}

let measurer: OffscreenCanvasRenderingContext2D | null = null;

/** Default pictures: the page renderer (browser only). */
export const defaultDeps: PdfDeps = {
  async itemPicture(it) {
    const { paintItem, decodeAsset } = await import("../items/paint");
    const c = await paintItem(it, ITEM_PICTURE_SCALE, { bitmap: decodeAsset }, 4096);
    const blob = c instanceof OffscreenCanvas ? await c.convertToBlob({ type: "image/png" }) : await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("picture failed"))), "image/png"));
    return { kind: "png", bytes: new Uint8Array(await blob.arrayBuffer()) };
  },
  async font(f, b, i) {
    const { fontBytes } = await import("../items/fonts");
    return fontBytes(f, b, i);
  },
  measure(text, style) {
    measurer ??= new OffscreenCanvas(1, 1).getContext("2d")!;
    measurer.font = cssFont(style);
    return measurer.measureText(text).width;
  },
  async picture(r) {
    const { renderPage } = await import("./raster");
    const c = await renderPage(r.doc, r.files, r.page, { dpi: r.dpi, background: r.background, marks: r.marks, strokes: r.ids ? (s) => r.ids!.includes(s.id) : undefined });
    let src: HTMLCanvasElement = c;
    if (r.clip) {
      const k = c.width / pageSizeOf(r.doc.setup, r.doc.pages.get(r.page))[0];
      const [x, y, w, h] = r.clip.map((v) => v * k);
      src = document.createElement("canvas");
      src.width = Math.max(1, Math.round(w));
      src.height = Math.max(1, Math.round(h));
      src.getContext("2d")!.drawImage(c, -x, -y);
    }
    const blob = await new Promise<Blob>((res, rej) => src.toBlob((b) => (b ? res(b) : rej(new Error("picture failed"))), r.kind === "jpg" ? "image/jpeg" : "image/png", 0.92));
    return { kind: r.kind, bytes: new Uint8Array(await blob.arrayBuffer()) };
  },
};
