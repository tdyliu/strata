import { describe, expect, it } from "vitest";
import { sha256 } from "../brush/assets";
import { makePdf } from "../pdf/fixtures";
import { readBg, type Bg } from "./background";
import { NoteDoc, toY, LOCAL } from "./note";
import { applyCopyOf, applyPdfPages, applyTemplate } from "./pagestyle";
import { buildStroke } from "../ink/stroke";
import { LEGACY } from "../brush/defaults";
import { DEFAULT_PRESSURE } from "../ink/pressure";

const pdfBg: Bg = { kind: "pdf", asset: "c".repeat(64), index: 0 };

function withPdfPage() {
  const d = NoteDoc.create(undefined, [{ bg: pdfBg, size: [816, 1056] }]);
  d.ydoc.transact(
    () => d.strokes(0).push([toY(buildStroke({ id: "s", brush: "pen", def: LEGACY.pen, color: "#000000", size: 3, pressure: DEFAULT_PRESSURE, points: [1, 2, 0.5, 0, 0, 0] }))]),
    LOCAL,
  );
  d.undo.clear();
  return d;
}

describe("page style", () => {
  it("template choice clears bg and sets template on chosen pages, as one undo step", () => {
    const d = withPdfPage();
    applyTemplate(d, [0], "grid");
    expect(d.pages.get(0).get("template")).toBe("grid");
    expect(readBg(d.pages.get(0))).toBeNull();
    expect(d.pages.get(0).get("w")).toBe(816); // keeps its size
    d.undo.undo();
    expect(readBg(d.pages.get(0))).toEqual(pdfBg);
    expect(d.pages.get(0).get("template")).toBe("blank");
  });

  it("copy of page sets bg and size but copies no strokes", () => {
    const d = withPdfPage();
    d.addPage(1);
    applyCopyOf(d, [1], 0);
    const p = d.pages.get(1);
    expect(readBg(p)).toEqual(pdfBg);
    expect([p.get("w"), p.get("h")]).toEqual([816, 1056]);
    expect(d.strokes(1).length).toBe(0);
    expect(d.strokes(0).length).toBe(1);
  });

  it("from-PDF apply inserts the extra pages after the target and stores the PDF once", async () => {
    const d = withPdfPage();
    d.addPage(1);
    const files = new Map<string, Uint8Array>();
    const bytes = await makePdf({ sizes: [[612, 792], [612, 792], [842, 595]] });
    await applyPdfPages(d, files, 1, bytes, [0, 2]);
    const sha = await sha256(bytes);
    expect([...files.keys()]).toEqual([`assets/${sha}.pdf`]);
    expect(d.pages.length).toBe(3);
    expect(readBg(d.pages.get(1))).toEqual({ kind: "pdf", asset: sha, index: 0 });
    expect(readBg(d.pages.get(2))).toEqual({ kind: "pdf", asset: sha, index: 2 });
    expect(d.pages.get(2).get("w")).toBeCloseTo(842 * (96 / 72));
    d.undo.undo();
    expect(d.pages.length).toBe(2);
    expect(readBg(d.pages.get(1))).toBeNull();
  });
});
