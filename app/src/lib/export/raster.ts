/**
 * Page pictures for export: one page drawn by its own hidden Renderer at a chosen dpi
 * (96 world units per inch), background straight from pdf.js at full resolution.
 */
import { readBg } from "../doc/background";
import { layerOf } from "../doc/layers";
import { readMarks } from "../doc/marks";
import { fromY, type NoteDoc } from "../doc/note";
import { pageSizeOf } from "../doc/paper";
import { template } from "../doc/templates";
import { Renderer, type DrawItem, type PageDraw } from "../ink/renderer";
import { itemCorners, readItem, type Item } from "../doc/items";
import type { ObjectDraw } from "../items/backend";
import { kindOf, shownSize } from "../items/kinds";
import { decodeAsset, paintItem } from "../items/paint";
import "../items/builtins";
import type { Stroke } from "../ink/stroke";
import { addSource, pdfDoc, renderBg } from "../pdf/bg";
import { fieldValue, pageFields, type Field } from "../pdf/forms";

/** Largest canvas side; above it the dpi is lowered. */
export const MAX_SIDE = 16384;

export interface RenderOpts {
  dpi: number;
  /** Paper, template, PDF or image, form values and highlights. Without it: ink only, on transparency. */
  background: boolean;
  /** Only these layer ids (visible ones by default). */
  layers?: string[];
  marks?: boolean;
  strokes?: (s: Stroke) => boolean;
  /** Apply each layer's opacity (default); layered exports keep it as a property instead. */
  layerOpacity?: boolean;
  /** Sticky notes on top; default: when all shown layers are drawn. */
  stickies?: boolean;
}

/** The page's objects a picture shows: on its layers (under their ink) and stickies on top. None when strokes are picked. */
export function objectsFor(doc: NoteDoc, page: number, opts: Pick<RenderOpts, "layers" | "strokes" | "stickies">): { byLayer: Map<string, Item[]>; top: Item[] } {
  const byLayer = new Map<string, Item[]>();
  const top: Item[] = [];
  if (opts.strokes) return { byLayer, top };
  const layers = doc.layers(page);
  const want = new Set(opts.layers ?? layers.filter((l) => !l.hidden).map((l) => l.id));
  const stickies = opts.stickies ?? opts.layers === undefined;
  for (const it of doc.items(page).toArray().map(readItem)) {
    if (!kindOf(it).onLayer) {
      if (stickies) top.push(it);
      continue;
    }
    const l = layerOf(it.layer, layers);
    if (!want.has(l)) continue;
    const list = byLayer.get(l);
    if (list) list.push(it);
    else byLayer.set(l, [it]);
  }
  return { byLayer, top };
}

/** Objects painted at the export scale, as quads in page units. */
async function paintObjects(items: Item[], k: number, rect: { x: number; y: number; w: number; h: number }): Promise<ObjectDraw[]> {
  const out: ObjectDraw[] = [];
  for (const it of items) {
    const c = await paintItem(it, k, { bitmap: decodeAsset }, MAX_SIDE);
    const src = await createImageBitmap(c);
    const [w, h] = shownSize(it);
    out.push({ src, corners: itemCorners({ x: it.x, y: it.y, w, h, rot: it.rot }).flat(), uv: [0, 0, 1, 1], clip: rect, opacity: it.opacity });
  }
  return out;
}

export async function renderPage(doc: NoteDoc, files: Map<string, Uint8Array>, page: number, opts: RenderOpts): Promise<HTMLCanvasElement> {
  const y = doc.pages.get(page);
  const [w, h] = pageSizeOf(doc.setup, y);
  const k = Math.min(opts.dpi / 96, MAX_SIDE / w, MAX_SIDE / h);
  const W = Math.max(1, Math.round(w * k));
  const H = Math.max(1, Math.round(h * k));
  const rect = { x: 0, y: 0, w, h };

  const layers = doc.layers(page);
  const want = new Set(opts.layers ?? layers.filter((l) => !l.hidden).map((l) => l.id));
  const strokes = doc
    .strokes(page)
    .toArray()
    .map(fromY)
    .filter((s) => want.has(layerOf(s.layer, layers)) && (opts.strokes?.(s) ?? true));
  const off = addSource(() => files);
  try {
    const objs = objectsFor(doc, page, opts);
    const groups: Group[] = [];
    for (const l of layers.filter((l) => want.has(l.id)))
      groups.push({
        opacity: opts.layerOpacity === false ? 1 : l.opacity,
        objects: await paintObjects(objs.byLayer.get(l.id) ?? [], k, rect),
        items: strokes.filter((s) => layerOf(s.layer, layers) === l.id).map((s): DrawItem => ({ ...s, off: [0, 0], clip: rect })),
      });
    const top = await paintObjects(objs.top, k, rect);
    try {
      return await drawAll(doc, page, y, opts, W, H, k, rect, groups.filter((g) => g.items.length || g.objects.length), top);
    } finally {
      for (const d of [...groups.flatMap((g) => g.objects), ...top]) (d.src as ImageBitmap).close();
    }
  } finally {
    off();
  }
}

type Group = { opacity: number; objects: ObjectDraw[]; items: DrawItem[] };

async function drawAll(doc: NoteDoc, page: number, y: ReturnType<NoteDoc["pages"]["get"]>, opts: RenderOpts, W: number, H: number, k: number, rect: { x: number; y: number; w: number; h: number }, groups: Group[], top: ObjectDraw[]): Promise<HTMLCanvasElement> {
  if (opts.background) {
    const bg = await background(doc, page, W);
    const pg: PageDraw = {
      rect,
      color: doc.setup.color,
      template: template(y.get("template") as string | undefined),
      unbounded: false,
      bg,
      marks: opts.marks === false ? [] : readMarks(y).map((m) => ({ color: m.color, quads: m.quads })),
    };
    const out = draw(W, H, k, pg, groups, top);
    bg?.close();
    return out;
  }
  // Ink alone: drawn on white and on black, alpha from the difference (the GL canvas is opaque).
  const plain = (color: string): PageDraw => ({ rect, color, template: template("blank"), unbounded: false });
  const white = draw(W, H, k, plain("#ffffff"), groups, top);
  const black = draw(W, H, k, plain("#000000"), groups, top);
  const a = white.getContext("2d")!.getImageData(0, 0, W, H);
  const b = black.getContext("2d")!.getImageData(0, 0, W, H).data;
  const px = a.data;
  for (let i = 0; i < px.length; i += 4) {
    const alpha = 255 - (px[i] - b[i] + px[i + 1] - b[i + 1] + px[i + 2] - b[i + 2]) / 3;
    const k = alpha > 0 ? 255 / alpha : 0;
    px[i] = Math.min(255, b[i] * k);
    px[i + 1] = Math.min(255, b[i + 1] * k);
    px[i + 2] = Math.min(255, b[i + 2] * k);
    px[i + 3] = Math.max(0, Math.min(255, Math.round(alpha)));
  }
  white.getContext("2d")!.putImageData(a, 0, 0);
  return white;
}

function draw(W: number, H: number, k: number, pg: PageDraw, groups: Group[], top: ObjectDraw[]): HTMLCanvasElement {
  const gl = document.createElement("canvas");
  const r = new Renderer(gl);
  try {
    r.resize(W, H, 1);
    r.setView({ x: 0, y: 0, scale: k, angle: 0 });
    r.rebuild([pg], groups, top);
    r.present([]);
    const out = document.createElement("canvas");
    out.width = W;
    out.height = H;
    // Same task as the draw: the drawing buffer is still there without preserveDrawingBuffer.
    out.getContext("2d", { willReadFrequently: true })!.drawImage(gl, 0, 0);
    return out;
  } finally {
    r.release();
    (gl.getContext("webgl2") as WebGL2RenderingContext | null)?.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

/** The page's PDF or image at `px` wide, with form values drawn in (the screen shows them as inputs). */
async function background(doc: NoteDoc, page: number, px: number): Promise<ImageBitmap | null> {
  const y = doc.pages.get(page);
  const bg = readBg(y);
  if (!bg) return null;
  const rotate = Number(y.get("rotate")) || 0;
  const bmp = await renderBg({ ...bg, rotate }, px);
  const values = y.get("fields") as { size: number } | undefined;
  if (bg.kind !== "pdf") return bmp;
  const fields = await pageFields(await (await pdfDoc(bg.asset)).getPage(bg.index + 1), rotate);
  if (!fields.length && !values?.size) return bmp;
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext("2d")!;
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  ctx.scale(px / pageSizeOf(doc.setup, y)[0], px / pageSizeOf(doc.setup, y)[0]);
  for (const f of fields) drawField(ctx, f, fieldValue(doc, page, f.name) ?? f.value);
  return c.transferToImageBitmap();
}

function drawField(ctx: OffscreenCanvasRenderingContext2D, f: Field, v: string | boolean | undefined) {
  const [x, y, w, h] = f.rect;
  ctx.fillStyle = ctx.strokeStyle = "#000";
  if ((f.type === "text" || f.type === "choice") && typeof v === "string" && v) {
    const size = Math.max(6, Math.min(h * 0.62, 16));
    ctx.font = `${size}px Helvetica, Arial, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    if (f.multiline) v.split("\n").forEach((line, i) => ctx.fillText(line, x + 2, y + size * (0.7 + i * 1.15)));
    else ctx.fillText(v, x + 2, y + h / 2);
    ctx.restore();
  } else if (f.type === "checkbox" && v === true) {
    ctx.lineWidth = Math.max(1, h * 0.12);
    ctx.beginPath();
    ctx.moveTo(x + w * 0.2, y + h * 0.55);
    ctx.lineTo(x + w * 0.42, y + h * 0.78);
    ctx.lineTo(x + w * 0.8, y + h * 0.25);
    ctx.stroke();
  } else if (f.type === "radio" && v !== undefined && v === f.exportValue) {
    ctx.beginPath();
    ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.28, 0, Math.PI * 2);
    ctx.fill();
  }
}
