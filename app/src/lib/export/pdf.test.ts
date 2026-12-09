import { describe, expect, it } from "vitest";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString } from "pdf-lib";
import { LEGACY } from "../brush/defaults";
import { addMark } from "../doc/marks";
import { NoteDoc } from "../doc/note";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke } from "../ink/stroke";
import { makePdf, makePng } from "../pdf/fixtures";
import { setField } from "../pdf/forms";
import { pdfToNote } from "../pdf/import";
import { openPdf, PT } from "../pdf/pdfjs";
import { buildPdf, type PdfDeps } from "./pdf";

const pen = (pts: number[]) => buildStroke({ id: "x", brush: "", def: LEGACY.pen, color: "#C8412E", size: 4, pressure: DEFAULT_PRESSURE, points: pts });
const seg = (x0: number, y0: number, x1: number, y1: number) => pen([x0, y0, 0.6, 0, 0, 0, x1, y1, 0.6, 0, 0, 40]);
/** Node has no WebGL: pages and textured strokes come back as plain PNGs. */
const deps: PdfDeps = { picture: async () => ({ kind: "png", bytes: await makePng(8, 8) }) };

async function note(extra: Parameters<typeof makePdf>[0] = {}) {
  const src = await makePdf({ sizes: [[612, 792], [842, 595]], text: "Hello", form: true, outline: true, metadata: true, attachment: true, js: true, ...extra });
  const { doc, files } = await pdfToNote(src, { template: "blank" });
  doc.addPage(2); // a plain page after the PDF ones
  doc.addStrokes(0, [seg(100, 100, 300, 120)]);
  doc.addStrokes(2, [seg(10, 10, 60, 60)]);
  addMark(doc, 0, { quads: [96, 107, 300, 107, 96, 133, 300, 133], color: "#F2D43A", text: "Hello 1" });
  setField(doc, 0, "name", "Ada");
  setField(doc, 0, "agree", true);
  return { doc, files };
}

function annots(d: PDFDocument, i: number): PDFDict[] {
  const a = d.getPage(i).node.Annots();
  return a ? a.asArray().map((r) => d.context.lookup(r, PDFDict)) : [];
}
const nm = (a: PDFDict) => (a.lookupMaybe(PDFName.of("NM"), PDFString)?.decodeText() ?? "");
const sub = (a: PDFDict) => a.get(PDFName.of("Subtype"))?.toString();

describe("buildPdf strata", () => {
  it("strata: page count, sizes and rotation match the note", async () => {
    const { doc, files } = await note({ rotate: [0, 90] });
    const out = await PDFDocument.load(await buildPdf(doc, files, "strata", { title: "T" }, deps));
    expect(out.getPageCount()).toBe(3);
    const pdf = await openPdf(await buildPdf(doc, files, "strata", { title: "T" }, deps));
    for (let i = 0; i < 3; i++) {
      const vp = (await pdf.getPage(i + 1)).getViewport({ scale: PT });
      const p = doc.pages.get(i);
      const rot = Number(p.get("rotate")) || 0;
      const [w, h] = rot % 180 ? [p.get("h"), p.get("w")] : [p.get("w"), p.get("h")];
      expect(vp.width).toBeCloseTo(Number(w ?? doc.setup.w), 0);
      expect(vp.height).toBeCloseTo(Number(h ?? doc.setup.h), 0);
    }
    expect((await pdf.getPage(2)).rotate).toBe(90);
    await pdf.loadingTask.destroy();
  });

  it("strata: one Ink annotation per ribbon stroke tagged strata:<id>, Highlight per mark", async () => {
    const { doc, files } = await note();
    const out = await PDFDocument.load(await buildPdf(doc, files, "strata", { title: "T" }, deps));
    const ids = doc.strokes(0).toArray().map((m) => `strata:${m.get("id")}`);
    const a0 = annots(out, 0);
    expect(a0.filter((a) => sub(a) === "/Ink").map(nm)).toEqual(ids);
    expect(a0.filter((a) => sub(a) === "/Highlight").map(nm)).toEqual([expect.stringMatching(/^strata:mark:/)]);
    expect(annots(out, 2).filter((a) => sub(a) === "/Ink")).toHaveLength(1);
    expect(a0.find((a) => sub(a) === "/Ink")!.get(PDFName.of("AP"))).toBeDefined();
  });

  it("strata: attachments strata.yjs and strata.json present; strata.yjs loads into an equal NoteDoc", async () => {
    const { doc, files } = await note();
    const pdf = await openPdf(await buildPdf(doc, files, "strata", { title: "T" }, deps));
    const att = (await pdf.getAttachments())!; // pdf.js 6: a Map of names; content on request
    const yjs = (await pdf.getAttachmentContent("strata.yjs"))!;
    const json = (await pdf.getAttachmentContent("strata.json"))!;
    await pdf.loadingTask.destroy();
    expect([...att.keys()].sort()).toEqual(["strata.json", "strata.yjs"]);
    const back = NoteDoc.load(yjs);
    expect(back.pages.toJSON()).toEqual(doc.pages.toJSON());
    expect(JSON.parse(new TextDecoder().decode(json))).toMatchObject({ v: 1, pages: 3 });
  });

  it("strata: form values written", async () => {
    const { doc, files } = await note();
    const form = (await PDFDocument.load(await buildPdf(doc, files, "strata", { title: "T" }, deps))).getForm();
    expect(form.getTextField("name").getText()).toBe("Ada");
    expect(form.getCheckBox("agree").isChecked()).toBe(true);
  });

  it("rotation: a stroke at page-local (10, 10) on a page rotated 90 lands at the same spot on the exported page", async () => {
    const { doc, files } = await pdfToNote(await makePdf({ sizes: [[612, 792]], rotate: [90] }), { template: "blank" });
    doc.addStrokes(0, [seg(10, 10, 200, 50)]);
    const bytes = await buildPdf(doc, files, "strata", { title: "T" }, deps);
    const out = await PDFDocument.load(bytes);
    const ink = annots(out, 0).find((a) => sub(a) === "/Ink")!;
    const first = ink.lookup(PDFName.of("InkList"), PDFArray).lookup(0, PDFArray);
    const [ux, uy] = [0, 1].map((k) => first.lookup(k, PDFNumber).asNumber());
    const pdf = await openPdf(bytes);
    const [sx, sy] = (await pdf.getPage(1)).getViewport({ scale: PT }).convertToViewportPoint(ux, uy);
    await pdf.loadingTask.destroy();
    const s = doc.strokes(0).get(0);
    expect(s).toBeDefined();
    expect(sx).toBeCloseTo(10, 0);
    expect(sy).toBeCloseTo(10, 0);
  });
});

describe("buildPdf universal", () => {
  it("universal: no annotations from Strata, no attachments, form has no fields, page text still extractable", async () => {
    const { doc, files } = await note();
    const bytes = await buildPdf(doc, files, "universal", { title: "T" }, deps);
    const out = await PDFDocument.load(bytes);
    for (let i = 0; i < 3; i++) expect(annots(out, i).filter((a) => nm(a).startsWith("strata:"))).toEqual([]);
    expect(out.getForm().getFields()).toEqual([]);
    const pdf = await openPdf(bytes);
    expect((await pdf.getAttachments())?.size ?? 0).toBe(0);
    const text = (await (await pdf.getPage(1)).getTextContent()).items.map((t) => ("str" in t ? t.str : "")).join("");
    expect(text).toContain("Hello");
    const info = (await pdf.getMetadata()).info as Record<string, unknown>;
    expect(info.Title).toBe("T");
    expect(info.Author).toBeUndefined();
    await pdf.loadingTask.destroy();
  });
});

describe("buildPdf redact", () => {
  it("redact: no text, no fonts, bare catalog, Info has only Producer", async () => {
    const { doc, files } = await note();
    const bytes = await buildPdf(doc, files, "redact", { title: "T", dpi: 150 }, deps);
    const pdf = await openPdf(bytes);
    for (let i = 1; i <= pdf.numPages; i++) expect((await (await pdf.getPage(i)).getTextContent()).items).toEqual([]);
    await pdf.loadingTask.destroy();
    const out = await PDFDocument.load(bytes, { updateMetadata: false });
    // pdf-lib always writes an empty /Font dictionary; it must stay empty.
    for (const p of out.getPages()) expect((p.node.Resources()?.lookupMaybe(PDFName.of("Font"), PDFDict)?.keys() ?? []).length).toBe(0);
    const keys = out.catalog.keys().map(String);
    for (const k of ["/AcroForm", "/Outlines", "/Names", "/Metadata"]) expect(keys).not.toContain(k);
    const info = out.context.lookup(out.context.trailerInfo.Info, PDFDict);
    expect(info.keys().map(String)).toEqual(["/Producer"]);
  });

  it("redact: rotated page renders upright", async () => {
    const { doc, files } = await pdfToNote(await makePdf({ sizes: [[612, 792]], rotate: [90] }), { template: "blank" });
    const out = await PDFDocument.load(await buildPdf(doc, files, "redact", { title: "T" }, deps));
    const p = out.getPage(0);
    expect(p.getRotation().angle).toBe(0);
    expect([p.getWidth(), p.getHeight()]).toEqual([792, 612]);
  });
});
