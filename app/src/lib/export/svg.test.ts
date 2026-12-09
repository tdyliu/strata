import { describe, expect, it } from "vitest";
import { LEGACY } from "../brush/defaults";
import { addMark } from "../doc/marks";
import { NoteDoc } from "../doc/note";
import { DEFAULT_PRESSURE } from "../ink/pressure";
import { buildStroke } from "../ink/stroke";
import { pageSvg } from "./svg";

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
