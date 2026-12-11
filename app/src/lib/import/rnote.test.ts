import { describe, expect, it } from "vitest";
import { importerFor } from "./registry";
import "./builtins";
import { fromY } from "../doc/note";
import { readItem } from "../doc/items";

async function gzip(text: string): Promise<Uint8Array> {
  const s = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

const el = (x: number, y: number, p = 0.5) => ({ pos: [x, y], pressure: p });
const black = { r: 0, g: 0, b: 0, a: 1 };
const brush = (els: ReturnType<typeof el>[]) => ({
  value: { brushstroke: { path: { start: els[0], segments: els.slice(1).map((e) => ({ lineto: { end: e } })) }, style: { smooth: { stroke_width: 2, stroke_color: black } } } },
});
const file = (layout: string, strokes: unknown[], version = "0.15.2") =>
  JSON.stringify({
    version,
    data: {
      engine_snapshot: {
        document: { x: 0, y: 0, width: 1123, height: 3174, config: { format: { width: 1123, height: 1587, dpi: 96 }, background: { color: { r: 1, g: 1, b: 1, a: 1 }, pattern: "lines" }, layout } },
        stroke_components: strokes,
      },
    },
  });

const run = async (json: string) => importerFor("a.rnote")!.run(await gzip(json), "a", { template: "blank" });

describe("Rnote import", () => {
  it("brings a brush stroke in with its points and colour", async () => {
    const { doc } = await run(file("fixed_size", [brush([el(10, 10, 0.2), el(20, 20), el(30, 30, 1)]), { value: null }]));
    expect(doc.strokes(0).length).toBe(1);
    const s = fromY(doc.strokes(0).get(0));
    expect(s.points.length / 6).toBe(3);
    expect(s.color).toBe("#000000");
    expect(doc.setup.paper).toBe("custom");
    expect(doc.setup.w).toBe(1123);
    expect(doc.pages.get(0).get("template")).toBe("lined");
  });

  it("splits a fixed-size document into pages by height", async () => {
    const { doc } = await run(file("fixed_size", [brush([el(10, 2000), el(20, 2010)])]));
    expect(doc.pages.length).toBe(2);
    expect(doc.strokes(1).length).toBe(1);
    expect(fromY(doc.strokes(1).get(0)).points[1]).toBeCloseTo(2000 - 1587, 3);
  });

  it("maps layouts: infinite to Canvas, continuous to endless", async () => {
    expect((await run(file("infinite", []))).doc.setup.paper).toBe("infinite");
    expect((await run(file("continuous_vertical", []))).doc.setup.paper).toBe("endless");
  });

  it("brings text in as a text box", async () => {
    const t = { value: { textstroke: { text: "Hi", affine: [1, 0, 0, 1, 50, 60], text_style: { font_family: "serif", font_size: 32, color: black } } } };
    const { doc } = await run(file("fixed_size", [t]));
    expect((readItem(doc.items(0).get(0)) as { text: string }).text).toBe("Hi");
  });

  it("refuses files from a newer Rnote", async () => {
    await expect(run(file("fixed_size", [], "1.0.0"))).rejects.toThrow(/newer Rnote/);
  });

  it("rejects a damaged file", async () => {
    const good = await gzip(file("fixed_size", []));
    await expect(importerFor("a.rnote")!.run(good.slice(0, 15), "a", { template: "blank" })).rejects.toThrow(/rnote|Rnote/);
  });
});

describe("Rnote hostile input", () => {
  it("rejects a zero page height instead of making endless pages", async () => {
    const j = JSON.parse(file("fixed_size", []));
    j.data.engine_snapshot.document.config.format.height = 0;
    await expect(run(JSON.stringify(j))).rejects.toThrow(/damaged/);
  });
  it("calls gzipped JSON without a version not an Rnote file", async () => {
    await expect(run(JSON.stringify({ hello: 1 }))).rejects.toThrow(/isn't an Rnote/);
  });
});
