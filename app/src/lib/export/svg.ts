/**
 * A page as SVG at 96 dpi (1 world unit = 1 px): vector paper, ruling and ribbon strokes;
 * PDF backgrounds and textured strokes as embedded PNGs.
 */
import { readBg } from "../doc/background";
import { layerOf } from "../doc/layers";
import { readMarks } from "../doc/marks";
import { fromY, type NoteDoc } from "../doc/note";
import { pageSizeOf } from "../doc/paper";
import { template } from "../doc/templates";
import { strokeOutline } from "./outline";
import { defaultDeps, ruling, type PdfDeps } from "./pdf";

const BG_DPI = 200;
const STROKE_DPI = 200;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const r2 = (v: number) => +v.toFixed(2);

export function dataUri(bytes: Uint8Array, mime = "image/png"): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(s)}`;
}

export async function pageSvg(doc: NoteDoc, files: Map<string, Uint8Array>, page: number, deps: PdfDeps = defaultDeps): Promise<string> {
  const y = doc.pages.get(page);
  const [w, h] = pageSizeOf(doc.setup, y);
  const out: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${r2(w)}" height="${r2(h)}" viewBox="0 0 ${r2(w)} ${r2(h)}">`];
  out.push(`<rect width="100%" height="100%" fill="${esc(doc.setup.color)}"/>`);
  if (readBg(y)) {
    const pic = await deps.picture({ doc, files, page, dpi: BG_DPI, background: true, only: "", marks: false, kind: "png" });
    out.push(`<image href="${dataUri(pic.bytes)}" width="${r2(w)}" height="${r2(h)}" preserveAspectRatio="none"/>`);
  } else {
    const rl = ruling(template(y.get("template") as string | undefined), w, h, doc.setup.color);
    if (rl?.lines) out.push(`<path d="${rl.lines}" fill="none" stroke="${rl.color}" stroke-width="1"/>`);
    if (rl?.dots) out.push(`<path d="${rl.dots}" fill="none" stroke="${rl.color}" stroke-width="2.4" stroke-linecap="round"/>`);
  }
  const marks = readMarks(y);
  if (marks.length) {
    out.push(`<g style="mix-blend-mode:multiply">`);
    for (const m of marks)
      for (let k = 0; k + 7 < m.quads.length; k += 8) {
        const q = m.quads.slice(k, k + 8).map(r2);
        out.push(`<polygon points="${q[0]},${q[1]} ${q[2]},${q[3]} ${q[6]},${q[7]} ${q[4]},${q[5]}" fill="${esc(m.color)}" fill-opacity="0.35"/>`);
      }
    out.push(`</g>`);
  }
  const layers = doc.layers(page);
  for (const m of doc.strokes(page).toArray()) {
    const s = fromY(m);
    const layer = layers.find((l) => l.id === layerOf(s.layer, layers));
    if (!layer || layer.hidden || s.def.eraser) continue;
    const blend = s.def.blend === "multiply" ? ` style="mix-blend-mode:multiply"` : "";
    const d = strokeOutline(s, s.def);
    if (d) {
      const op = s.def.opacity * (s.opacity ?? 1) * layer.opacity;
      out.push(`<path d="${d}" fill="${esc(s.color)}" fill-rule="nonzero"${op < 1 ? ` fill-opacity="${r2(op)}"` : ""}${blend}/>`);
    } else {
      const b = s.bbox;
      const clip: [number, number, number, number] = [b[0] - s.size, b[1] - s.size, b[2] - b[0] + 2 * s.size, b[3] - b[1] + 2 * s.size];
      const pic = await deps.picture({ doc, files, page, dpi: STROKE_DPI, background: false, only: s.id, clip, kind: "png" });
      const op = (s.opacity ?? 1) * layer.opacity;
      out.push(`<image href="${dataUri(pic.bytes)}" x="${r2(clip[0])}" y="${r2(clip[1])}" width="${r2(clip[2])}" height="${r2(clip[3])}"${op < 1 ? ` opacity="${r2(op)}"` : ""}${blend}/>`);
    }
  }
  out.push("</svg>");
  return out.join("\n");
}
