/**
 * Page styles: what a page shows under the ink. A registry of sources (templates, clean copies
 * of PDF pages, pages from another PDF, images) that the page style menu lists with previews.
 * Every apply is one undo step.
 */
import { sha256 } from "../brush/assets";
import { openPdf, PT } from "../pdf/pdfjs";
import { assetName, readBg, type Bg } from "./background";
import type { NoteDoc } from "./note";
import { templates } from "./templates";

export interface StyleCtx {
  doc: NoteDoc;
  /** Pages the choice applies to (the selection, or the current page). */
  pages: number[];
  files: Map<string, Uint8Array>;
  /** Asks the user for a file; null on cancel. Supplied by the UI. */
  pickFile(kind: "pdf" | "image"): Promise<{ bytes: Uint8Array; name: string } | null>;
  /** Asks which pages of a PDF to use; null on cancel. Supplied by the UI. */
  pickPdfPages(bytes: Uint8Array): Promise<number[] | null>;
}

export interface StyleChoice {
  id: string;
  label: string;
  /** What the preview draws: a template's ruling, or a background. Absent: an action button. */
  preview?: { template: string } | { bg: Bg; rotate: number; size: [number, number] };
  apply(ctx: StyleCtx): Promise<void> | void;
}

export interface PageStyleSource {
  id: string;
  label: string;
  choices(ctx: Omit<StyleCtx, "pickFile" | "pickPdfPages">): StyleChoice[];
}

const sources: PageStyleSource[] = [];

export function registerPageStyle(src: PageStyleSource) {
  const i = sources.findIndex((s) => s.id === src.id);
  if (i >= 0) sources[i] = src;
  else sources.push(src);
}

export function pageStyles(): PageStyleSource[] {
  return sources;
}

/** Sets a template on pages, clearing any background; they keep their size. */
export function applyTemplate(doc: NoteDoc, pages: number[], id: string) {
  doc.group(() => {
    for (const i of pages) {
      const p = doc.pages.get(i);
      if (!p) continue;
      p.set("template", id);
      p.delete("bg");
    }
  });
}

/** Gives pages the background (and size and rotation) of page `from`, without its ink. */
export function applyCopyOf(doc: NoteDoc, pages: number[], from: number) {
  const src = doc.pages.get(from);
  const bg = src && readBg(src);
  if (!bg) return;
  doc.group(() => {
    for (const i of pages) {
      const p = doc.pages.get(i);
      if (!p) continue;
      p.set("bg", { ...bg });
      p.set("template", "blank");
      for (const k of ["w", "h", "rotate"]) {
        if (src.get(k) !== undefined) p.set(k, src.get(k));
        else p.delete(k);
      }
    }
  });
}

/**
 * Pages of another PDF: the first chosen page becomes page `target`'s background, the rest
 * are inserted after it. The PDF is stored once.
 */
export async function applyPdfPages(doc: NoteDoc, files: Map<string, Uint8Array>, target: number, bytes: Uint8Array, picks: number[]) {
  if (!picks.length) return;
  const asset = await sha256(bytes);
  const pdf = await openPdf(bytes);
  const items: { bg: Bg; size: [number, number]; rotate?: number }[] = [];
  try {
    for (const index of picks) {
      const page = await pdf.getPage(index + 1);
      const [x0, y0, x1, y1] = page.view;
      items.push({ bg: { kind: "pdf", asset, index }, size: [(x1 - x0) * PT, (y1 - y0) * PT], rotate: page.rotate % 360 || undefined });
    }
  } finally {
    await pdf.loadingTask.destroy();
  }
  files.set(assetName(items[0].bg), bytes);
  doc.group(() => {
    const [first, ...rest] = items;
    const p = doc.pages.get(target);
    p.set("bg", first.bg);
    p.set("template", "blank");
    p.set("w", first.size[0]);
    p.set("h", first.size[1]);
    if (first.rotate) p.set("rotate", first.rotate);
    else p.delete("rotate");
    if (rest.length) doc.addPagesWithBg(target + 1, rest);
  });
}

/** An image as the background of pages; `size` in world units. */
export async function applyImage(doc: NoteDoc, files: Map<string, Uint8Array>, pages: number[], bytes: Uint8Array, size: [number, number]) {
  const jpg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const bg: Bg = { kind: "image", asset: await sha256(bytes), ext: jpg ? "jpg" : "png" };
  files.set(assetName(bg), bytes);
  doc.group(() => {
    for (const i of pages) {
      const p = doc.pages.get(i);
      if (!p) continue;
      p.set("bg", bg);
      p.set("template", "blank");
      p.set("w", size[0]);
      p.set("h", size[1]);
      p.delete("rotate");
    }
  });
}

/** An image's page size: its pixels at 96 dpi, scaled down to A4 width when wider than two A4 widths. */
export function imagePageSize(w: number, h: number): [number, number] {
  const A4 = 794;
  const k = w > 2 * A4 ? A4 / w : 1;
  return [w * k, h * k];
}

registerPageStyle({
  id: "templates",
  label: "Templates",
  choices: () =>
    templates().map((t) => ({ id: `template:${t.id}`, label: t.label, preview: { template: t.id }, apply: (c) => applyTemplate(c.doc, c.pages, t.id) })),
});

registerPageStyle({
  id: "copies",
  label: "Clean copy of a page",
  choices: ({ doc }) => {
    const seen = new Set<string>();
    return doc.pages.toArray().flatMap((p, i) => {
      const bg = readBg(p);
      if (!bg) return [];
      const key = JSON.stringify(bg);
      if (seen.has(key)) return [];
      seen.add(key);
      const rotate = Number(p.get("rotate")) || 0;
      const size: [number, number] = [Number(p.get("w")), Number(p.get("h"))];
      return [{ id: `copy:${i}`, label: `Page ${i + 1}`, preview: { bg, rotate, size }, apply: (c: StyleCtx) => applyCopyOf(c.doc, c.pages, i) }];
    });
  },
});

registerPageStyle({
  id: "files",
  label: "From a file",
  choices: () => [
    {
      id: "pdf",
      label: "From PDF…",
      apply: async (c) => {
        const f = await c.pickFile("pdf");
        if (!f) return;
        const picks = await c.pickPdfPages(f.bytes);
        if (picks?.length) await applyPdfPages(c.doc, c.files, Math.min(...c.pages), f.bytes, picks);
      },
    },
    {
      id: "image",
      label: "From image…",
      apply: async (c) => {
        const f = await c.pickFile("image");
        if (!f) return;
        const bmp = await createImageBitmap(new Blob([f.bytes as BlobPart]));
        const size = imagePageSize(bmp.width, bmp.height);
        bmp.close();
        await applyImage(c.doc, c.files, c.pages, f.bytes, size);
      },
    },
  ],
});
