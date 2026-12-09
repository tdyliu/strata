import { sha256 } from "../brush/assets";
import { assetName, type Bg } from "../doc/background";
import { NoteDoc } from "../doc/note";
import { openPdf, PT } from "./pdfjs";

export interface Imported {
  doc: NoteDoc;
  files: Map<string, Uint8Array>;
  /** Something the user should know about how the file opened. */
  notice?: string;
}

/**
 * A PDF as a note: one page per PDF page, each with the PDF page as its background, sized in
 * world units at rotation 0 and turned by the page's /Rotate. No page is rendered here.
 */
export async function pdfToNote(bytes: Uint8Array, opts: { template: string; password?: string }): Promise<Imported> {
  const pdf = await openPdf(bytes, opts.password);
  try {
    const asset = await sha256(bytes);
    const pages: { bg: Bg; size: [number, number]; rotate?: number }[] = [];
    for (let i = 0; i < pdf.numPages; i++) {
      const page = await pdf.getPage(i + 1);
      const [x0, y0, x1, y1] = page.view;
      pages.push({ bg: { kind: "pdf", asset, index: i }, size: [(x1 - x0) * PT, (y1 - y0) * PT], rotate: page.rotate % 360 || undefined });
    }
    const [w, h] = pages[0].size;
    const doc = NoteDoc.create({ paper: "custom", w, h, template: opts.template }, pages);
    const files = new Map([[assetName(pages[0].bg), bytes]]);
    return { doc, files };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
