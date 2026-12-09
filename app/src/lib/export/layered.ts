/**
 * Layered pictures for painting apps: PSD and OpenRaster, one file per page. The bottom layer
 * is "Page" (paper, template or PDF, highlights); above it each Strata layer, ink only, with its
 * opacity and visibility kept as layer properties rather than baked in, with its objects; sticky
 * notes go on a top layer of their own.
 */
import { writePsd } from "ag-psd";
import type { NoteDoc } from "../doc/note";
import { objectsFor, renderPage, type RenderOpts } from "./raster";

type Pixels = { width: number; height: number; data: Uint8ClampedArray };

export interface LayerPicture {
  name: string;
  image: Pixels;
  png: Uint8Array;
  opacity: number;
  hidden: boolean;
}

const THUMB = 256;

async function png(c: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("couldn't encode the picture"))), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}

const pixels = (c: HTMLCanvasElement): Pixels => c.getContext("2d")!.getImageData(0, 0, c.width, c.height);

/** One picture of a layered export: its name, how to draw it, and its layer properties. */
export interface LayerPlan {
  name: string;
  opts: Omit<RenderOpts, "dpi">;
  opacity: number;
  hidden: boolean;
}

/** Bottom first: "Page", each layer of the page (ink and its objects), then "Sticky notes" if there are any. */
export function layerPlan(doc: NoteDoc, page: number): LayerPlan[] {
  const plan: LayerPlan[] = [{ name: "Page", opts: { background: true, strokes: () => false }, opacity: 1, hidden: false }];
  for (const l of doc.layers(page)) plan.push({ name: l.name, opts: { background: false, layers: [l.id], layerOpacity: false, stickies: false }, opacity: l.opacity, hidden: l.hidden });
  if (objectsFor(doc, page, { layers: [] , stickies: true }).top.length) plan.push({ name: "Sticky notes", opts: { background: false, layers: [], stickies: true }, opacity: 1, hidden: false });
  return plan;
}

export async function layerPictures(doc: NoteDoc, files: Map<string, Uint8Array>, page: number, dpi: number): Promise<LayerPicture[]> {
  const out: LayerPicture[] = [];
  for (const p of layerPlan(doc, page)) {
    const c = await renderPage(doc, files, page, { ...p.opts, dpi });
    out.push({ name: p.name, image: pixels(c), png: await png(c), opacity: p.opacity, hidden: p.hidden });
  }
  return out;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** OpenRaster zip entries, `mimetype` first and stored as the format requires. */
export function oraEntries(pics: LayerPicture[], w: number, h: number, merged: Uint8Array, thumb: Uint8Array): [string, Uint8Array, boolean][] {
  const enc = new TextEncoder();
  const layers = pics
    .map((p, i) => `<layer src="data/${i}.png" name="${esc(p.name)}" opacity="${+p.opacity.toFixed(3)}" visibility="${p.hidden ? "hidden" : "visible"}"/>`)
    .reverse();
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.5" w="${w}" h="${h}"><stack>\n${layers.join("\n")}\n</stack></image>\n`;
  return [
    ["mimetype", enc.encode("image/openraster"), true],
    ["stack.xml", enc.encode(xml), false],
    ...pics.map((p, i): [string, Uint8Array, boolean] => [`data/${i}.png`, p.png, true]),
    ["Thumbnails/thumbnail.png", thumb, true],
    ["mergedimage.png", merged, true],
  ];
}

export function psdBytes(pics: LayerPicture[], w: number, h: number): Uint8Array {
  const buf = writePsd(
    { width: w, height: h, children: pics.map((p) => ({ name: p.name, opacity: p.opacity, hidden: p.hidden, imageData: p.image })) },
    { generateThumbnail: false, noBackground: true },
  );
  return new Uint8Array(buf);
}

/** The page as shown, and a thumbnail of it at most THUMB px on its long side. */
async function merged(doc: NoteDoc, files: Map<string, Uint8Array>, page: number, dpi: number) {
  const full = await renderPage(doc, files, page, { dpi, background: true });
  const k = Math.min(1, THUMB / Math.max(full.width, full.height));
  const t = document.createElement("canvas");
  t.width = Math.max(1, Math.round(full.width * k));
  t.height = Math.max(1, Math.round(full.height * k));
  t.getContext("2d")!.drawImage(full, 0, 0, t.width, t.height);
  return { full: await png(full), thumb: await png(t), w: full.width, h: full.height };
}

export async function pagePsd(doc: NoteDoc, files: Map<string, Uint8Array>, page: number, dpi: number): Promise<Uint8Array> {
  const pics = await layerPictures(doc, files, page, dpi);
  return psdBytes(pics, pics[0].image.width, pics[0].image.height);
}

export async function pageOra(doc: NoteDoc, files: Map<string, Uint8Array>, page: number, dpi: number): Promise<[string, Uint8Array, boolean][]> {
  const pics = await layerPictures(doc, files, page, dpi);
  const m = await merged(doc, files, page, dpi);
  return oraEntries(pics, m.w, m.h, m.full, m.thumb);
}
