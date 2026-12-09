/** The exporters Strata ships, in menu order. PSD and OpenRaster register from layered.ts. */
import { NoteDoc } from "../doc/note";
import { buildPdf, type PdfMode } from "./pdf";
import { registerExporter, type ExportCtx, type OptionField } from "./registry";

const DPI: OptionField = { key: "dpi", label: "Resolution", kind: "select", choices: [[150, "150 dpi"], [300, "300 dpi"], [600, "600 dpi"]] };

/** The chosen pages as a note of their own (all pages: the note itself). */
export function subsetDoc(doc: NoteDoc, pages: number[]): NoteDoc {
  if (pages.length === doc.pages.length && pages.every((p, i) => p === i)) return doc;
  const d = NoteDoc.create(doc.setup);
  d.insertPages(1, doc.exportPages(pages));
  d.deletePages([0]);
  d.undo.clear();
  return d;
}

async function canvasBytes(c: HTMLCanvasElement, type: string, quality?: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("couldn't encode the picture"))), type, quality));
  return new Uint8Array(await blob.arrayBuffer());
}

const pdf = (id: string, label: string, mode: PdfMode, fields?: OptionField[]) =>
  registerExporter({
    id,
    label,
    ext: "pdf",
    perPage: false,
    fields,
    defaults: { dpi: 300 },
    run: async (c: ExportCtx, o) => [{ name: `${c.title}.pdf`, bytes: await buildPdf(subsetDoc(c.doc, c.pages), c.files, mode, { title: c.title, dpi: Number(o.dpi) as 150 | 300 | 600 }) }],
  });

pdf("strata.pdf", "Strata PDF", "strata");
pdf("strata.universal", "Universal PDF", "universal");
pdf("strata.redact", "Flatten & redact", "redact", [DPI]);

registerExporter({
  id: "strata.png",
  label: "PNG",
  ext: "png",
  perPage: true,
  fields: [{ ...DPI, choices: DPI.kind === "select" ? DPI.choices.slice(0, 2) : [] }, { key: "transparent", label: "Ink only, transparent background", kind: "toggle" }],
  defaults: { dpi: 150, transparent: false },
  async run(c, o) {
    const { renderPage } = await import("./raster");
    const out = [];
    for (const p of c.pages) {
      const cv = await renderPage(c.doc, c.files, p, { dpi: Number(o.dpi), background: !o.transparent });
      out.push({ name: `${c.title}-${p + 1}.png`, bytes: await canvasBytes(cv, "image/png") });
    }
    return out;
  },
});

registerExporter({
  id: "strata.jpeg",
  label: "JPEG",
  ext: "jpg",
  perPage: true,
  fields: [
    { ...DPI, choices: DPI.kind === "select" ? DPI.choices.slice(0, 2) : [] },
    { key: "quality", label: "Quality", kind: "select", choices: [[0.8, "Smaller file"], [0.92, "High"], [1, "Best"]] },
  ],
  defaults: { dpi: 150, quality: 0.92 },
  async run(c, o) {
    const { renderPage } = await import("./raster");
    const out = [];
    for (const p of c.pages) {
      const cv = await renderPage(c.doc, c.files, p, { dpi: Number(o.dpi), background: true });
      out.push({ name: `${c.title}-${p + 1}.jpg`, bytes: await canvasBytes(cv, "image/jpeg", Number(o.quality)) });
    }
    return out;
  },
});

registerExporter({
  id: "strata.svg",
  label: "SVG",
  ext: "svg",
  perPage: true,
  async run(c) {
    const { pageSvg } = await import("./svg");
    const out = [];
    for (const p of c.pages) out.push({ name: `${c.title}-${p + 1}.svg`, bytes: new TextEncoder().encode(await pageSvg(c.doc, c.files, p)) });
    return out;
  },
});

registerExporter({
  id: "strata.note",
  label: "Strata note",
  ext: "strata",
  perPage: false,
  run: async (c) => [{ name: `${c.title}.strata`, note: true as const }],
});

const LAYERED_DPI: OptionField = { key: "dpi", label: "Resolution", kind: "select", choices: [[150, "150 dpi"], [300, "300 dpi"]] };

registerExporter({
  id: "strata.psd",
  label: "Photoshop (PSD)",
  ext: "psd",
  perPage: true,
  fields: [LAYERED_DPI],
  defaults: { dpi: 150 },
  async run(c, o) {
    const { pagePsd } = await import("./layered");
    const out = [];
    for (const p of c.pages) out.push({ name: `${c.title}-${p + 1}.psd`, bytes: await pagePsd(c.doc, c.files, p, Number(o.dpi)) });
    return out;
  },
});

registerExporter({
  id: "strata.ora",
  label: "OpenRaster",
  ext: "ora",
  perPage: true,
  fields: [LAYERED_DPI],
  defaults: { dpi: 150 },
  async run(c, o) {
    const { pageOra } = await import("./layered");
    const out = [];
    for (const p of c.pages) out.push({ name: `${c.title}-${p + 1}.ora`, zip: await pageOra(c.doc, c.files, p, Number(o.dpi)) });
    return out;
  },
});
