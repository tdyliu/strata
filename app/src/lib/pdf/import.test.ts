import { describe, expect, it } from "vitest";
import { readBg } from "../doc/background";
import { sha256 } from "../brush/assets";
import { makeEncryptedPdf, makePdf } from "./fixtures";
import { pdfToNote } from "./import";
import { PdfPasswordError } from "./pdfjs";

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
