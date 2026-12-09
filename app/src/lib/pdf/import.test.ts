import { describe, expect, it } from "vitest";
import { readBg } from "../doc/background";
import { sha256 } from "../brush/assets";
import { makeEncryptedPdf, makePdf } from "./fixtures";
import { pdfToNote } from "./import";
import { openPdf, PdfPasswordError } from "./pdfjs";
import { PDFDict, PDFDocument, PDFName, PDFString } from "pdf-lib";
import { normalize, type BrushDef } from "../brush/def";
import { LEGACY } from "../brush/defaults";
import { brushOf } from "../doc/note";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke } from "../ink/stroke";
import { buildPdf, type PdfDeps } from "../export/pdf";
import { makePng } from "./fixtures";
import { stripStrata } from "./strip";
import { objectsFixture, RED_SHA, RED_PNG } from "../doc/fixtures";
import { readItem } from "../doc/items";
import "../items/builtins";

describe("pdfToNote", () => {
  it("makes one page per PDF page with sizes in world units", async () => {
    const { doc } = await pdfToNote(await makePdf({ sizes: [[612, 792], [842, 595]] }), { template: "lined" });
    expect(doc.pages.length).toBe(2);
    expect([doc.pages.get(0).get("w"), doc.pages.get(0).get("h")]).toEqual([816, 1056]);
    expect(doc.pages.get(1).get("w")).toBeCloseTo(842 * (96 / 72));
    expect(doc.setup.template).toBe("lined");
  });

  it("PDF pages themselves carry no ruling", async () => {
    const { doc } = await pdfToNote(await makePdf(), { template: "lined" });
    expect(doc.pages.get(0).get("template")).toBe("blank");
  });

  it("stores the PDF once under assets/<sha>.pdf", async () => {
    const bytes = await makePdf({ sizes: [[612, 792], [612, 792]] });
    const { doc, files } = await pdfToNote(bytes, { template: "blank" });
    const sha = await sha256(bytes);
    expect([...files.keys()]).toEqual([`assets/${sha}.pdf`]);
    expect(readBg(doc.pages.get(1))).toEqual({ kind: "pdf", asset: sha, index: 1 });
  });

  it("keeps /Rotate", async () => {
    const { doc } = await pdfToNote(await makePdf({ rotate: [90] }), { template: "blank" });
    expect(doc.pages.get(0).get("rotate")).toBe(90);
  });

  it("asks for a password, then rejects a wrong one, then opens", async () => {
    const bytes = await makeEncryptedPdf("secret");
    await expect(pdfToNote(bytes, { template: "blank" })).rejects.toEqual(new PdfPasswordError(false));
    await expect(pdfToNote(bytes, { template: "blank", password: "nope" })).rejects.toMatchObject({ wrong: true });
    const { doc } = await pdfToNote(bytes, { template: "blank", password: "secret" });
    expect(doc.pages.length).toBe(1);
  });

  it("damaged bytes reject with a message", async () => {
    await expect(pdfToNote(new TextEncoder().encode("%PDF-1.7 garbage"), { template: "blank" })).rejects.toThrow(/./);
  });
});

describe("Strata PDFs", () => {
  const deps: PdfDeps = { picture: async () => ({ kind: "png", bytes: await makePng(8, 8) }) };
  const seg = (def: BrushDef) =>
    buildStroke({ id: "x", brush: "", def, color: "#2450A8", size: 5, pressure: DEFAULT_PRESSURE, points: [50, 50, 0.5, 0, 0, 0, 200, 90, 0.5, 0, 0, 30] });

  async function saved() {
    const { doc, files } = await pdfToNote(await makePdf({ sizes: [[612, 792], [612, 792]], text: "Hi" }), { template: "blank" });
    const layer = doc.addLayer(0);
    doc.addStrokes(0, [{ ...seg(normalize({ v: 1, name: "Mine", spacing: 0.1, opacity: 0.7 })!), layer }]);
    doc.addStrokes(1, [seg(LEGACY.pen)]);
    return { doc, bytes: await buildPdf(doc, files, "strata", { title: "T" }, deps) };
  }

  it("reopening a Strata PDF restores strokes, layers and brushes", async () => {
    const { doc, bytes } = await saved();
    const back = await pdfToNote(bytes, { template: "blank" });
    expect(back.notice).toBeUndefined();
    expect(back.doc.strokes(0).length).toBe(1);
    expect(back.doc.strokes(1).length).toBe(1);
    expect(back.doc.layers(0)).toEqual(doc.layers(0));
    expect(brushOf(back.doc.ydoc, String(back.doc.strokes(0).get(0).get("brush"))).name).toBe("Mine");
    const sha = await sha256(back.files.get([...back.files.keys()].find((k) => k.endsWith(".pdf"))!)!);
    expect([0, 1].map((i) => readBg(back.doc.pages.get(i)))).toEqual([
      { kind: "pdf", asset: sha, index: 0 },
      { kind: "pdf", asset: sha, index: 1 },
    ]);
  });

  it("reopen strips strata annotations from the background asset", async () => {
    const { bytes } = await saved();
    const back = await pdfToNote(bytes, { template: "blank" });
    const asset = await PDFDocument.load(back.files.get([...back.files.keys()].find((k) => k.endsWith(".pdf"))!)!);
    const nms = asset.getPages().flatMap((p) => (p.node.Annots()?.asArray() ?? []).map((r) => asset.context.lookup(r, PDFDict).lookupMaybe(PDFName.of("NM"), PDFString)?.decodeText() ?? ""));
    expect(nms.filter((n) => n.startsWith("strata:"))).toEqual([]);
    const pdf = await openPdf(back.files.get([...back.files.keys()].find((k) => k.endsWith(".pdf"))!)!.slice());
    expect((await pdf.getAttachments())?.size ?? 0).toBe(0);
    await pdf.loadingTask.destroy();
  });

  it("page-count mismatch imports fresh with the notice", async () => {
    const { bytes } = await saved();
    const edited = await PDFDocument.load(bytes);
    edited.addPage();
    const back = await pdfToNote(await edited.save(), { template: "blank" });
    expect(back.notice).toBe("This PDF was changed in another app since Strata saved it, so its ink opens as part of the page.");
    expect(back.doc.pages.length).toBe(3);
    expect(back.doc.strokes(0).length).toBe(0);
  });

  it("stripStrata keeps foreign annotations", async () => {
    const { bytes } = await saved();
    const d = await PDFDocument.load(bytes);
    const foreign = d.context.register(d.context.obj({ Type: "Annot", Subtype: "Text", Rect: [10, 10, 30, 30], NM: PDFString.of("someone-else"), Contents: PDFString.of("hi") }));
    d.getPage(0).node.addAnnot(foreign);
    const out = await PDFDocument.load(await stripStrata(await d.save()));
    const nms = (out.getPage(0).node.Annots()?.asArray() ?? []).map((r) => out.context.lookup(r, PDFDict).lookupMaybe(PDFName.of("NM"), PDFString)?.decodeText());
    expect(nms).toEqual(["someone-else"]);
  });
});

describe("Strata PDF objects round trip", () => {
  const nodeFs = (): Promise<{ readFileSync(p: string): Uint8Array }> => import(/* @vite-ignore */ "node:" + "fs");
  const deps: PdfDeps = {
    picture: async () => ({ kind: "png", bytes: RED_PNG }),
    itemPicture: async () => ({ kind: "png", bytes: RED_PNG }),
    measure: (t) => t.length * 9,
    font: async () => new Uint8Array((await nodeFs()).readFileSync("static/fonts/pdf/IBMPlexSans-Regular.woff")),
  };
  const strataNms = async (bytes: Uint8Array) => {
    const d = await PDFDocument.load(bytes);
    return d.getPages().flatMap((p) => (p.node.Annots()?.asArray() ?? []).map((r) => d.context.lookup(r, PDFDict).lookupMaybe(PDFName.of("NM"), PDFString)?.decodeText() ?? "")).filter((n) => n.startsWith("strata:item:"));
  };

  it("round trip restores items and image assets, and the stripped background has no strata annotations", async () => {
    const { doc, files } = objectsFixture();
    const bytes = await buildPdf(doc, files, "strata", { title: "T" }, deps);
    const back = await pdfToNote(bytes, { template: "blank" });
    expect(back.doc.items(0).toArray().map(readItem).map((i) => i.kind)).toEqual(["image", "text", "sticky"]);
    expect(back.files.get(`assets/${RED_SHA}.png`)).toEqual(RED_PNG);
    const bg = back.files.get([...back.files.keys()].find((k) => k.endsWith(".pdf"))!)!;
    expect(await strataNms(bg)).toEqual([]);
  });

  it("saving twice does not duplicate annotations", async () => {
    const { doc, files } = objectsFixture();
    const once = await buildPdf(doc, files, "strata", { title: "T" }, deps);
    const back = await pdfToNote(once, { template: "blank" });
    const twice = await buildPdf(back.doc, back.files, "strata", { title: "T" }, deps);
    expect((await strataNms(twice)).sort()).toEqual((await strataNms(once)).sort());
    expect(await strataNms(once)).toHaveLength(3);
  });
});
