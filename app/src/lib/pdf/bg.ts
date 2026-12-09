/**
 * Page backgrounds for display: one bitmap cache shared by the canvas and the thumbnails,
 * fed from the files of every open note. PDF pages render through pdf.js at the size asked
 * for, already turned to the page's rotation.
 */
import { assetName, type Bg } from "../doc/background";
import { imageQuality } from "../brush/quality";
import { BgCache } from "./cache";
import { openPdf, pdfjs, type PDFDocumentProxy } from "./pdfjs";

/** Decoded pixels kept, by image quality (Standard suits modest devices). */
export const CACHE_CAP = { standard: 96 * 2 ** 20, high: 256 * 2 ** 20 };
/** Widest render of one page, by image quality. */
export const MAX_PX = { standard: 2048, high: 4096 };

export type ShownBg = Bg & { rotate?: number };

const sources = new Set<() => Map<string, Uint8Array>>();
const passwords = new Map<string, string>();

/** Makes a note's files (`assets/…`) available to the background loader while its tab is open. */
export function addSource(files: () => Map<string, Uint8Array>): () => void {
  sources.add(files);
  return () => sources.delete(files);
}

/** The password a PDF asset was opened with, so its pages can be rendered later. */
export function rememberPassword(asset: string, pw: string) {
  passwords.set(asset, pw);
}

export function assetBytes(name: string): Uint8Array | undefined {
  for (const m of sources) {
    const b = m().get(name);
    if (b) return b;
  }
  return undefined;
}

/** A few open PDFs, most recent last; older ones are closed. */
const docs = new Map<string, Promise<PDFDocumentProxy>>();
const MAX_DOCS = 4;

export function pdfDoc(asset: string): Promise<PDFDocumentProxy> {
  let d = docs.get(asset);
  if (d) {
    docs.delete(asset);
    docs.set(asset, d);
    return d;
  }
  const bytes = assetBytes(`assets/${asset}.pdf`);
  if (!bytes) return Promise.reject(new Error("PDF not loaded"));
  d = openPdf(bytes, passwords.get(asset));
  docs.set(asset, d);
  d.catch(() => docs.delete(asset));
  while (docs.size > MAX_DOCS) {
    const [k, old] = docs.entries().next().value!;
    docs.delete(k);
    void old.then((p) => p.loadingTask.destroy(), () => {});
  }
  return d;
}

/** Renders a background `px` wide (in its shown orientation). */
/** Renders a background at `px` wide, straight from the source (no cache): the cache and export use it. */
export async function renderBg(bg: ShownBg, px: number): Promise<ImageBitmap> {
  const rotate = bg.rotate ?? 0;
  if (bg.kind === "pdf") {
    const page = await (await pdfDoc(bg.asset)).getPage(bg.index + 1);
    const base = page.getViewport({ scale: 1, rotation: rotate });
    const viewport = page.getViewport({ scale: px / base.width, rotation: rotate });
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const { AnnotationMode } = await pdfjs();
    // Form widgets are drawn by the form overlay; every other annotation is part of the page.
    await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, canvas: canvas as unknown as HTMLCanvasElement, viewport, annotationMode: AnnotationMode.ENABLE_FORMS }).promise;
    page.cleanup();
    return canvas.transferToImageBitmap();
  }
  const bytes = assetBytes(assetName(bg));
  if (!bytes) throw new Error("image not loaded");
  const img = await createImageBitmap(new Blob([bytes as BlobPart]));
  const turned = rotate === 90 || rotate === 270;
  const [w, h] = turned ? [img.height, img.width] : [img.width, img.height];
  const k = Math.min(1, px / w);
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  const ctx = canvas.getContext("2d")!;
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotate * Math.PI) / 180);
  const [dw, dh] = turned ? [canvas.height, canvas.width] : [canvas.width, canvas.height];
  ctx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
  img.close();
  return canvas.transferToImageBitmap();
}

export const bgCache = new BgCache(CACHE_CAP.standard, renderBg);
const ready = new Set<() => void>();
bgCache.onReady = () => ready.forEach((f) => f());

/** Calls `fn` whenever a background bitmap arrives; returns the unsubscribe. */
export function onBgReady(fn: () => void): () => void {
  ready.add(fn);
  return () => ready.delete(fn);
}

export function syncCacheCap() {
  bgCache.cap = CACHE_CAP[imageQuality()];
  bgCache.evict();
}

export const bgKey = (bg: ShownBg) => `${bg.asset}:${bg.kind === "pdf" ? bg.index : "img"}:${bg.rotate ?? 0}`;

/** Waits (up to `ms`) for a background at least about `px` wide; null if it doesn't come. */
export function bgBitmapReady(bg: ShownBg, px: number, ms = 5000): Promise<ImageBitmap | null> {
  const now = bgBitmap(bg, px);
  if (now && now.width >= px / 1.5) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = (b: ImageBitmap | null) => {
      off();
      clearTimeout(timer);
      resolve(b);
    };
    const off = onBgReady(() => {
      const b = bgCache.has(bgKey(bg)) ? bgBitmap(bg, px) : null;
      if (b && b.width >= px / 1.5) done(b);
    });
    const timer = setTimeout(() => done(bgBitmap(bg, px)), ms);
  });
}

/** The cached bitmap for a page's background, queueing a render `px` wide (capped by quality). */
export function bgBitmap(bg: ShownBg, px: number): ImageBitmap | null {
  return bgCache.get(bgKey(bg), bg, Math.min(MAX_PX[imageQuality()], Math.max(64, Math.round(px))));
}
