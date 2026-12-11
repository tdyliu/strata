import { describe, expect, it } from "vitest";
import { LEGACY } from "../brush/defaults";
import { addMark } from "../doc/marks";
import { NoteDoc } from "../doc/note";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke } from "../ink/stroke";
import { pageSvg } from "./svg";
import { objectsFixture, FIXTURE_STYLE, RED_PNG, RED_SHA } from "../doc/fixtures";
import type { Item } from "../doc/items";
import type { PictureReq } from "./pdf";
import "../items/builtins";

const seg = (y: number) => buildStroke({ id: "x", brush: "", def: LEGACY.pen, color: "#2450A8", size: 4, pressure: DEFAULT_PRESSURE, points: [20, y, 0.5, 0, 0, 0, 300, y + 10, 0.5, 0, 0, 30] });

describe("pageSvg", () => {
  it("pageSvg has one path per ribbon stroke and the page's size", async () => {
    const d = NoteDoc.create({ template: "lined" });
    d.addStrokes(0, [seg(100), seg(200)]);
    addMark(d, 0, { quads: [10, 10, 50, 10, 10, 30, 50, 30], color: "#F2D43A", text: "x" });
    const svg = await pageSvg(d, new Map(), 0);
    const [w, h] = [d.setup.w, d.setup.h];
    expect(svg).toMatch(new RegExp(`^<svg [^>]*width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"`));
    expect(svg.match(/<path [^>]*fill-rule="nonzero"/g)).toHaveLength(2);
    expect(svg).toContain('fill="#2450A8"');
    expect(svg).toContain("mix-blend-mode:multiply");
    expect(svg).toContain('<rect width="100%" height="100%" fill="#'); // paper
  });
});

describe("pageSvg objects", () => {
  const fake = {
    picture: async (_r: PictureReq) => ({ kind: "png" as const, bytes: RED_PNG }),
    itemPicture: async (_it: Item) => ({ kind: "png" as const, bytes: new Uint8Array([7, 7, 7]) }),
    measure: (s: string) => s.length * 8,
  };

  it("text box exports as <text> with one <tspan> per wrapped line", async () => {
    const d = NoteDoc.create();
    d.addItem(0, { kind: "text", text: "alpha beta gamma & <delta>", style: { ...FIXTURE_STYLE, align: "center" }, x: 200, y: 100, w: 100, h: 80, rot: 0, opacity: 1 });
    const svg = await pageSvg(d, new Map(), 0, fake);
    const text = svg.match(/<text [^>]*>.*?<\/text>/s)![0];
    expect(text).toContain(`font-family="'Strata Sans', sans-serif"`);
    expect(text).toContain(`text-anchor="middle"`);
    expect([...text.matchAll(/<tspan /g)]).toHaveLength(3);
    expect(text).toContain("gamma &amp;</tspan>");
    expect(text).toContain("&lt;delta&gt;</tspan>");
  });

  it("image exports as clipped <image> with rotate transform", async () => {
    const d = NoteDoc.create();
    d.addItem(0, { kind: "image", asset: RED_SHA, ext: "png", crop: [0.5, 0, 0.5, 1], x: 100, y: 100, w: 40, h: 30, rot: 30, opacity: 0.5 });
    const files = new Map([[`assets/${RED_SHA}.png`, RED_PNG]]);
    const svg = await pageSvg(d, files, 0, fake);
    expect(svg).toMatch(/<g transform="translate\(100 100\) rotate\(30\) translate\(-20 -15\)" opacity="0.5"><svg width="40" height="30" overflow="hidden"><image href="data:image\/png;base64,[^"]+" x="-40" y="0" width="80" height="30" preserveAspectRatio="none"\/><\/svg><\/g>/);
  });

  it("layer order: layer-1 image, layer-1 ink, layer-2 text, layer-2 ink, sticky last", async () => {
    const { doc, files } = objectsFixture();
    const svg = await pageSvg(doc, files, 0, fake);
    const order = [...svg.matchAll(/<image href="data:image\/png|fill="#2450A8"|<text |fill="#FFE58A"/g)].map((m) => ({ '<image href="data:image/png': "image", 'fill="#2450A8"': "ink", "<text ": "text", 'fill="#FFE58A"': "sticky" })[m[0]]);
    // The sticky's own note text follows its paper.
    expect(order).toEqual(["image", "ink", "text", "ink", "sticky", "text"]);
  });

  it("unknown kind exports its fallback picture", async () => {
    const d = NoteDoc.create();
    d.addItem(0, { kind: "chart", x: 50, y: 50, w: 20, h: 10, rot: 0, opacity: 1 } as never);
    const svg = await pageSvg(d, new Map(), 0, fake);
    expect(svg).toContain('<image href="data:image/png;base64,BwcH" width="20" height="10" preserveAspectRatio="none"/>');
  });
});

describe("pageSvg paper", () => {
  it("draws a texture as a repeating pattern", async () => {
    const d = NoteDoc.create({ template: "blank" });
    d.setSetup({ color: "#EEECE5", texture: "linen" });
    const svg = await pageSvg(d, new Map(), 0);
    expect(svg).toContain("<pattern");
    expect(svg).toContain('href="data:image/png;base64,');
  });

  it("uses the real colours whatever the theme", async () => {
    const d = NoteDoc.create({ template: "blank" });
    d.addStrokes(0, [buildStroke({ id: "k", brush: "", def: LEGACY.pen, color: "#000000", size: 4, pressure: DEFAULT_PRESSURE, points: [20, 50, 0.5, 0, 0, 0, 300, 60, 0.5, 0, 0, 30] })]);
    const svg = await pageSvg(d, new Map(), 0);
    expect(svg).toContain('fill="#000000"');
    expect(svg).toContain('<rect width="100%" height="100%" fill="#FFFFFF"/>');
  });
});
