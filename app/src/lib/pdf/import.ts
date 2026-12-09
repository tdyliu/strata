import { sha256 } from "../brush/assets";
import { assetName, type Bg } from "../doc/background";
import { LOAD, NoteDoc } from "../doc/note";
import { readBg } from "../doc/background";
import { pageSizeOf } from "../doc/paper";
import { stripStrata } from "./strip";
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
  let notice: string | undefined;
  try {
    const att = await pdf.getAttachments(); // pdf.js 6: names only; bytes on request
    if (att?.has("strata.json") && att.has("strata.yjs")) {
      const meta = JSON.parse(new TextDecoder().decode((await pdf.getAttachmentContent("strata.json")) ?? new Uint8Array())) as { pages?: number };
      if (meta.pages === pdf.numPages) return await reopen(bytes, (await pdf.getAttachmentContent("strata.yjs"))!, att, pdf);
      notice = "This PDF was changed in another app since Strata saved it, so its ink opens as part of the page.";
    }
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
    return { doc, files, notice };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/**
 * A PDF Strata saved: the note comes back from its attachment, over the PDF without Strata's
 * annotations. Pages that showed a PDF page or an image now show their saved PDF page (the
 * image is baked into it); plain pages keep their template.
 */
async function reopen(bytes: Uint8Array, yjs: Uint8Array, att: Map<string, unknown>, pdf: Awaited<ReturnType<typeof openPdf>>): Promise<Imported> {
  const doc = NoteDoc.load(yjs);
  const stripped = await stripStrata(bytes);
  const asset = await sha256(stripped);
  const files = new Map<string, Uint8Array>([[`assets/${asset}.pdf`, stripped]]);
  for (const name of att.keys()) {
    const m = /^strata-assets\/([0-9a-f]{64}\.(?:png|jpg))$/.exec(name);
    const b = m && (await pdf.getAttachmentContent(name));
    if (m && b) files.set(`assets/${m[1]}`, b);
  }
  doc.ydoc.transact(() => {
    doc.pages.forEach((p, i) => {
      const bg = readBg(p);
      if (!bg) return;
      if (bg.kind === "image") {
        // The saved page is the image as shown: its size, upright.
        const [w, h] = pageSizeOf(doc.setup, p);
        p.set("w", w);
        p.set("h", h);
        p.delete("rotate");
      }
      p.set("bg", { kind: "pdf", asset, index: i });
    });
  }, LOAD);
  doc.undo.clear();
  return { doc, files };
}
