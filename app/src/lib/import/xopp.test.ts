import { describe, expect, it } from "vitest";
import { importerFor } from "./registry";
import "./builtins";
import { readItem } from "../doc/items";
import { brushOf, fromY } from "../doc/note";

async function gzip(text: string): Promise<Uint8Array> {
  const s = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

const PAGE = (body: string, style = "lined", bg = `<background type="solid" color="#ffffffff" style="${style}"/>`) =>
  `<page width="595.27" height="841.89">${bg}<layer>${body}</layer></page>`;
const XOPP = (...pages: string[]) => `<?xml version="1.0" standalone="no"?><xournal creator="Xournal++ 1.2.3" fileversion="4"><title>T</title>${pages.join("")}</xournal>`;
const PX = 96 / 72;

async function run(xml: string) {
  const imp = importerFor("note.xopp");
  if (!imp) throw new Error("no xopp importer");
  return imp.run(await gzip(xml), "note", { template: "blank" });
}

describe("Xournal++ import", () => {
  it("makes one page per page at the right size, with its ruling and colour", async () => {
    const { doc } = await run(XOPP(PAGE(""), PAGE("", "graph")));
    expect(doc.pages.length).toBe(2);
    expect(doc.setup.w).toBeCloseTo(595.27 * PX, 0);
    expect(doc.setup.h).toBeCloseTo(841.89 * PX, 0);
    expect(doc.pages.get(0).get("template")).toBe("lined");
    expect(doc.pages.get(1).get("template")).toBe("grid");
    expect(doc.setup.color).toBe("#FFFFFF");
  });

  it("keeps per-point widths as pressure", async () => {
    const { doc } = await run(XOPP(PAGE(`<stroke tool="pen" color="#1e3a8aff" width="2 1 2 4">10 10 20 20 30 30</stroke>`)));
    const s = doc.strokes(0).toArray();
    expect(s).toHaveLength(1);
    const st = fromY(s[0]);
    const p = st.points;
    expect([p[2], p[8], p[14]].map((v) => +v.toFixed(2))).toEqual([0.25, 0.5, 1]);
    expect(st.size).toBeCloseTo(4 * PX, 3);
    expect(st.color).toBe("#1E3A8A");
    expect(p[0]).toBeCloseTo(10 * PX, 3);
  });

  it("maps a highlighter to Strata's highlighter", async () => {
    const { doc } = await run(XOPP(PAGE(`<stroke tool="highlighter" color="#ffff00a0" width="8">10 10 90 10</stroke>`)));
    const m = doc.strokes(0).get(0);
    expect(m.get("color")).toBe("#FFFF00");
    expect(brushOf(doc.ydoc, String(m.get("brush"))).blend).toBe("multiply");
  });

  it("brings text in as a text box", async () => {
    const { doc } = await run(XOPP(PAGE(`<text font="Sans" size="12" x="40" y="60" color="#000000ff">Hello</text>`)));
    const it0 = readItem(doc.items(0).get(0));
    expect(it0.kind).toBe("text");
    expect((it0 as { text: string }).text).toBe("Hello");
  });

  it("says when a page used a separate PDF", async () => {
    const { notice, doc } = await run(XOPP(PAGE("", "lined", `<background type="pdf" domain="absolute" filename="x.pdf" pageno="1"/>`)));
    expect(doc.pages.length).toBe(1);
    expect(notice).toContain("separate PDF");
  });

  it("counts what it can't show", async () => {
    const { notice } = await run(XOPP(PAGE(`<teximage left="1" top="1" right="9" bottom="9" text="x">AAAA</teximage>`)));
    expect(notice).toContain("skipped 1 item");
  });

  it("rejects a damaged file", async () => {
    const good = await gzip(XOPP(PAGE("")));
    const imp = importerFor("a.xopp")!;
    await expect(imp.run(good.slice(0, 20), "a", { template: "blank" })).rejects.toThrow(/xopp|Xournal/i);
  });
});

describe("Xournal++ hostile input", () => {
  it("rejects pages without a size", async () => {
    await expect(run(`<xournal><page><layer/></page></xournal>`)).rejects.toThrow(/damaged/);
  });
  it("skips a picture with bad base64 instead of failing", async () => {
    const { notice } = await run(XOPP(PAGE(`<image left="0" top="0" right="10" bottom="10">!!!not base64!!!</image>`)));
    expect(notice).toContain("skipped 1 item");
  });
});
