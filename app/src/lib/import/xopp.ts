/**
 * Xournal++ (.xopp, also old Xournal .xoj): gzipped XML. Pages, layers, strokes with per-point
 * widths, text and pictures come in editable. Units are PostScript points.
 */
import { NoteDoc } from "../doc/note";
import type { Stroke } from "../ink/stroke";
import { addPicture, addText, headText, fromBase64, gunzip, hexColor, report, strokeFrom, widthsToPressure, type ImportReport, type Tool } from "./map";
import { registerImporter } from "./registry";
import { parseXml, type XmlNode } from "./xml";

const PX = 96 / 72;

const TEMPLATES: Record<string, string> = { plain: "blank", lined: "lined", ruled: "lined", graph: "grid", dotted: "dots", isodotted: "dots", isograph: "grid", staves: "music" };

/** Xournal++ stores a base width, then (for pressure strokes) one width per point or per segment. */
function widths(attr: string, n: number): number[] {
  const v = attr.trim().split(/\s+/).map(Number).filter(Number.isFinite);
  if (v.length <= 1) return Array(n).fill(v[0] || 1);
  const per = v.slice(1);
  if (per.length >= n) return per.slice(0, n);
  if (per.length === n - 1) return [...per, per[n - 2]];
  return Array(n).fill(v[0]);
}

async function readXopp(bytes: Uint8Array): Promise<XmlNode> {
  let text: string;
  try {
    text = new TextDecoder().decode(await gunzip(bytes));
  } catch {
    throw new Error("This isn't a Xournal++ file, or it is damaged (xopp).");
  }
  let root: XmlNode;
  try {
    root = parseXml(text);
  } catch (e) {
    throw new Error(`The Xournal++ file is damaged (xopp): ${e instanceof Error ? e.message : e}`);
  }
  if (root.name !== "xournal") throw new Error("This isn't a Xournal++ file (xopp).");
  return root;
}

export async function importXopp(bytes: Uint8Array): Promise<{ doc: NoteDoc; files: Map<string, Uint8Array>; notice: string }> {
  const root = await readXopp(bytes);
  const pages = root.children.filter((c) => c.name === "page");
  if (!pages.length) throw new Error("The Xournal++ file has no pages (xopp).");
  const rep: ImportReport = { pages: pages.length, skipped: 0, notes: [] };
  const files = new Map<string, Uint8Array>();
  const bgOf = (p: XmlNode) => p.children.find((c) => c.name === "background");
  const first = pages[0];
  const bg0 = bgOf(first);
  const [pw, ph] = [Number(first.attrs.width), Number(first.attrs.height)];
  if (!(pw > 0 && ph > 0 && pw < 30000 && ph < 30000)) throw new Error("The Xournal++ file is damaged (xopp): a page has no size.");
  const doc = NoteDoc.create({
    paper: "custom",
    w: pw * PX,
    h: ph * PX,
    color: bg0?.attrs.type === "solid" && bg0.attrs.color ? hexColor(bg0.attrs.color).color : "#FFFFFF",
    template: TEMPLATES[bg0?.attrs.style ?? ""] ?? "blank",
  });
  const pdfPages: number[] = [];
  for (let i = 0; i < pages.length; i++) {
    const pg = pages[i];
    const bg = bgOf(pg);
    if (i > 0) doc.addPage(i, TEMPLATES[bg?.attrs.style ?? ""] ?? "blank");
    if (bg?.attrs.type === "pdf") pdfPages.push(i + 1);
    else if (bg && bg.attrs.type !== "solid") rep.skipped++;
    const layers = pg.children.filter((c) => c.name === "layer");
    for (let li = 0; li < layers.length; li++) {
      const layer = li === 0 ? doc.layers(i)[0].id : doc.addLayer(i);
      const strokes: Stroke[] = [];
      for (const el of layers[li].children) {
        if (el.name === "stroke") {
          const xy = el.text.trim().split(/\s+/).map(Number);
          const n = Math.floor(xy.length / 2);
          if (n < 1 || xy.some((v) => !Number.isFinite(v))) {
            rep.skipped++;
            continue;
          }
          const tool: Tool = el.attrs.tool === "highlighter" ? "highlighter" : "pen";
          if (el.attrs.tool === "eraser") continue;
          const { size, pressures } = widthsToPressure(widths(el.attrs.width ?? "1", n));
          const pts: [number, number, number][] = Array.from({ length: n }, (_, k) => [xy[2 * k] * PX, xy[2 * k + 1] * PX, pressures[k]]);
          strokes.push(strokeFrom({ points: pts, color: hexColor(el.attrs.color ?? "#000000ff").color, size: size * PX, tool, layer }));
        } else if (el.name === "text") {
          addText(doc, i, el.text, { x: Number(el.attrs.x) * PX, y: Number(el.attrs.y) * PX, size: Number(el.attrs.size || 12) * PX, color: hexColor(el.attrs.color ?? "#000000ff").color, font: el.attrs.font, layer });
        } else if (el.name === "image") {
          const [l, t, r, b] = ["left", "top", "right", "bottom"].map((k) => Number(el.attrs[k]) * PX);
          let bytes: Uint8Array | null = null;
          try {
            bytes = fromBase64(el.text);
          } catch {
            /* counted as skipped below */
          }
          const ok = !!bytes && (await addPicture(doc, files, i, bytes, { x: l, y: t, w: r - l, h: b - t }, layer));
          if (!ok) rep.skipped++;
        } else rep.skipped++;
      }
      if (strokes.length) doc.addStrokes(i, strokes);
    }
  }
  if (pdfPages.length)
    rep.notes.push(`${pdfPages.length === 1 ? `Page ${pdfPages[0]}` : `Pages ${pdfPages.join(", ")}`} used a separate PDF, which isn't in the file: import that PDF too and copy the ink over.`);
  doc.undo.clear();
  return { doc, files, notice: report(rep) };
}

registerImporter({ id: "xopp", label: "Xournal++", exts: ["xopp", "xoj"], run: (b) => importXopp(b), sniff: async (b) => /<xournal[\s>]/.test(await headText(b)) });
