import { textureOf, textureTile } from "./textures";
import { LEGACY } from "../brush/defaults";
import { brushOf } from "./note";
import type * as Y from "yjs";
import { POINT_STRIDE } from "../ink/stroke";
import { pageSizeOf, type Setup } from "./paper";
import { readBg } from "./background";
import { bgBitmapReady } from "../pdf/bg";
import { ruleColor, template } from "./templates";
import type { YStroke } from "./note";
import { readItem, type Item } from "./items";
import { kindOf, shownSize } from "../items/kinds";
import { decodeAsset, paintItem } from "../items/paint";
import "../items/builtins";

/** The page's objects (none on an older page). */
function pageItems(page: Y.Map<unknown>): Item[] {
  const arr = page.get("items") as Y.Array<Y.Map<unknown>> | undefined;
  return arr ? arr.toArray().map(readItem) : [];
}

function drawItem(ctx: Ctx, it: Item, src: CanvasImageSource | undefined) {
  if (!src) return;
  const [w, h] = shownSize(it);
  ctx.save();
  ctx.globalAlpha = it.opacity;
  ctx.translate(it.x, it.y);
  ctx.rotate((it.rot * Math.PI) / 180);
  ctx.drawImage(src, -w / 2, -h / 2, w, h);
  ctx.restore();
}

/** Thumbnails are this many CSS px wide; tall enough for a library card at 2x. */
export const THUMB_W = 240;

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

function points(m: YStroke): Float32Array {
  const raw = m.get("points") as Uint8Array;
  return new Float32Array(raw.slice().buffer); // copy: may be unaligned
}

/** World rectangle a thumbnail shows: the page, or for unbounded paper the ink plus a margin. */
export function thumbBounds(page: Y.Map<unknown>, setup: Setup): { x: number; y: number; w: number; h: number } {
  const [pw, ph] = pageSizeOf(setup, page);
  // Paged notes show the page; an endless page shows its first screenful.
  if (setup.paper !== "infinite") return { x: 0, y: 0, w: pw, h: ph };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const m of (page.get("strokes") as Y.Array<YStroke>).toArray()) {
    const p = points(m);
    for (let i = 0; i + 1 < p.length; i += POINT_STRIDE) {
      x0 = Math.min(x0, p[i]);
      x1 = Math.max(x1, p[i]);
      y0 = Math.min(y0, p[i + 1]);
      y1 = Math.max(y1, p[i + 1]);
    }
  }
  if (!Number.isFinite(x0)) return { x: 0, y: 0, w: pw, h: ph };
  // Ink plus a margin, widened to the page's aspect so cards line up.
  const m = 48;
  let w = x1 - x0 + 2 * m;
  let h = y1 - y0 + 2 * m;
  if (h / w < ph / pw) h = (w * ph) / pw;
  else w = (h * pw) / ph;
  return { x: (x0 + x1) / 2 - w / 2, y: (y0 + y1) / 2 - h / 2, w, h };
}

/** Draws a page (paper, template ruling, objects, ink, sticky notes) into ctx at `scale` CSS px per world unit. `pictures`: each object's painted picture, by id. */
export function drawPage(ctx: Ctx, page: Y.Map<unknown>, setup: Setup, scale: number, bg?: CanvasImageSource | null, pictures?: Map<string, CanvasImageSource>) {
  const b = thumbBounds(page, setup);
  const W = b.w * scale;
  const H = b.h * scale;
  ctx.save();
  ctx.fillStyle = setup.color;
  ctx.fillRect(0, 0, W, H);
  ctx.scale(scale, scale);
  ctx.translate(-b.x, -b.y);
  if (setup.texture && textureOf(setup.texture)) {
    // The tile repeats every TILE world units from the page origin, as on screen.
    const pat = ctx.createPattern(textureTile(setup.texture) as CanvasImageSource, "repeat");
    if (pat) {
      ctx.fillStyle = pat;
      ctx.fillRect(b.x, b.y, b.w, b.h);
    }
  }
  if (bg) {
    const [pw, ph] = pageSizeOf(setup, page);
    ctx.drawImage(bg, 0, 0, pw, ph);
  }
  drawRuling(ctx, template(page.get("template") as string | undefined), setup, b, scale);
  const items = pictures ? pageItems(page) : [];
  for (const it of items) if (kindOf(it).onLayer) drawItem(ctx, it, pictures!.get(it.id));
  ctx.lineCap = ctx.lineJoin = "round";
  for (const m of (page.get("strokes") as Y.Array<YStroke>).toArray()) {
    const p = points(m);
    if (p.length < POINT_STRIDE) continue;
    const brush = m.doc ? brushOf(m.doc, String(m.get("brush"))) : LEGACY.pen;
    if (brush.eraser) continue;
    ctx.globalAlpha = brush.opacity;
    ctx.globalCompositeOperation = brush.blend === "multiply" ? "multiply" : "source-over";
    ctx.strokeStyle = String(m.get("color") ?? "#22282A");
    ctx.lineWidth = Math.max(Number(m.get("size")) * 0.75, 0.75 / scale);
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    // Skip points closer than a device px apart: thumbnails don't need them.
    const minGap = 1 / scale;
    let [lx, ly] = [p[0], p[1]];
    for (let i = POINT_STRIDE; i < p.length; i += POINT_STRIDE) {
      if (Math.abs(p[i] - lx) + Math.abs(p[i + 1] - ly) < minGap && i + POINT_STRIDE < p.length) continue;
      ctx.lineTo(p[i], p[i + 1]);
      [lx, ly] = [p[i], p[i + 1]];
    }
    if (p.length === POINT_STRIDE) ctx.lineTo(p[0] + 0.01, p[1]);
    ctx.stroke();
  }
  for (const it of items) if (!kindOf(it).onLayer) drawItem(ctx, it, pictures!.get(it.id));
  ctx.restore();
}

function drawRuling(ctx: Ctx, t: ReturnType<typeof template>, setup: Setup, b: { x: number; y: number; w: number; h: number }, scale: number) {
  const dense = (every: number) => every * scale < 3;
  const paged = setup.paper !== "infinite";
  ctx.strokeStyle = ctx.fillStyle = ruleColor(setup.color);
  ctx.globalAlpha = 0.6;
  ctx.lineWidth = 1 / scale;
  ctx.beginPath();
  /** Lines every `every` units through `from`, but none above `from` when `clipTop`. */
  const hlines = (every: number, from: number, clipTop = false) => {
    const first = b.y <= from ? (clipTop ? from : from - Math.floor((from - b.y) / every) * every) : from + Math.ceil((b.y - from) / every) * every;
    for (let y = first; y <= b.y + b.h; y += every) {
      ctx.moveTo(b.x, y);
      ctx.lineTo(b.x + b.w, y);
    }
  };
  if (t.rule && !dense(t.rule.every)) hlines(t.rule.every, t.rule.top, paged);
  if (t.grid && !dense(t.grid)) {
    hlines(t.grid, 0);
    for (let x = Math.floor(b.x / t.grid) * t.grid; x <= b.x + b.w; x += t.grid) {
      ctx.moveTo(x, b.y);
      ctx.lineTo(x, b.y + b.h);
    }
  }
  if (t.staff && !dense(t.staff.gap)) {
    for (let y0 = t.staff.top; y0 + 4 * t.staff.gap <= b.y + b.h; y0 += t.staff.every)
      for (let k = 0; k < 5; k++) {
        ctx.moveTo(b.x, y0 + k * t.staff.gap);
        ctx.lineTo(b.x + b.w, y0 + k * t.staff.gap);
      }
  }
  if (t.margin) {
    ctx.moveTo(t.margin, b.y);
    ctx.lineTo(t.margin, paged && t.footer ? b.y + b.h - t.footer : b.y + b.h);
  }
  if (paged && t.footer) {
    ctx.moveTo(b.x, b.y + b.h - t.footer);
    ctx.lineTo(b.x + b.w, b.y + b.h - t.footer);
  }
  ctx.stroke();
  if (t.dots && !dense(t.dots)) {
    const r = 1.2 / scale;
    for (let y = Math.ceil(b.y / t.dots) * t.dots; y <= b.y + b.h; y += t.dots)
      for (let x = Math.ceil(b.x / t.dots) * t.dots; x <= b.x + b.w; x += t.dots) ctx.fillRect(x - r / 2, y - r / 2, r, r);
  }
  ctx.globalAlpha = 1;
}

const cache = new WeakMap<Y.Map<unknown>, { key: string; png: Uint8Array }>();
/** Changes seen per page, counted from its first thumbnail on: moved or recoloured ink keeps its ids. */
const versions = new WeakMap<Y.Map<unknown>, number>();

/** PNG thumbnail of a page, cached until anything on it or the paper changes. */
export async function pageThumb(page: Y.Map<unknown>, setup: Setup): Promise<Uint8Array> {
  const strokes = page.get("strokes") as Y.Array<YStroke> | undefined;
  if (!strokes) return new Uint8Array(); // page deleted while an earlier await was pending
  if (!versions.has(page)) {
    versions.set(page, 0);
    page.observeDeep(() => void versions.set(page, versions.get(page)! + 1));
  }
  const bg = readBg(page);
  const rotate = Number(page.get("rotate")) || 0;
  const items = pageItems(page);
  const key = `${versions.get(page)}|${JSON.stringify(setup)}`;
  const hit = cache.get(page);
  if (hit?.key === key) return hit.png;
  const b = thumbBounds(page, setup);
  const scale = (THUMB_W * 2) / b.w;
  const c = new OffscreenCanvas(Math.round(b.w * scale), Math.round(b.h * scale));
  const bmp = bg ? await bgBitmapReady({ ...bg, rotate }, c.width) : null;
  const pictures = new Map<string, CanvasImageSource>();
  for (const it of items) pictures.set(it.id, await paintItem(it, scale, { bitmap: decodeAsset }));
  drawPage(c.getContext("2d")!, page, setup, scale, bmp, pictures);
  const png = new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer());
  cache.set(page, { key, png });
  return png;
}
