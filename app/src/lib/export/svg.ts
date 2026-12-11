/**
 * A page as SVG at 96 dpi (1 world unit = 1 px): vector paper, ruling and ribbon strokes;
 * PDF backgrounds and textured strokes as embedded PNGs. Objects sit under their layer's ink, text
 * as <text>, images as cropped <image>; sticky notes on top.
 */
import { TILE, textureOf, texturePng } from "../doc/textures";
import { readBg } from "../doc/background";
import { layerOf } from "../doc/layers";
import { readMarks } from "../doc/marks";
import { fromY, type NoteDoc } from "../doc/note";
import { pageSizeOf } from "../doc/paper";
import { template } from "../doc/templates";
import { strokeOutline } from "./outline";
import { defaultDeps, ruling, type PdfDeps } from "./pdf";
import { objectsFor } from "./raster";
import type { Item } from "../doc/items";
import { kindOf, shownSize, type SvgEnv } from "../items/kinds";
import { assetBytes } from "../pdf/bg";
import "../items/builtins";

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
  if (doc.setup.texture && textureOf(doc.setup.texture)) {
    // The paper's tile, repeating from the page origin like on screen.
    const t = `${TILE}`;
    out.push(`<defs><pattern id="paper" width="${t}" height="${t}" patternUnits="userSpaceOnUse"><image href="${dataUri(await texturePng(doc.setup.texture))}" width="${t}" height="${t}"/></pattern></defs>`);
    out.push(`<rect width="100%" height="100%" fill="url(#paper)"/>`);
  }
  if (readBg(y)) {
    const pic = await deps.picture({ doc, files, page, dpi: BG_DPI, background: true, ids: [], marks: false, kind: "png" });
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
  const strokes = doc.strokes(page).toArray().map(fromY);
  const objs = objectsFor(doc, page, {});
  const env: SvgEnv = {
    href: (name) => {
      const b = files.get(name) ?? assetBytes(name);
      return b ? dataUri(b, name.endsWith(".jpg") ? "image/jpeg" : "image/png") : null;
    },
    measure: (text, style) => (deps.measure ?? defaultDeps.measure!)(text, style),
  };
  // Layer by layer: its objects under its ink. Sticky notes last.
  for (const layer of layers) {
    if (layer.hidden) continue;
    for (const it of objs.byLayer.get(layer.id) ?? []) out.push(await objectSvg(it, env, deps, layer.opacity));
    for (const s of strokes) {
      if (layerOf(s.layer, layers) !== layer.id || s.def.eraser) continue;
      const blend = s.def.blend === "multiply" ? ` style="mix-blend-mode:multiply"` : "";
      const d = strokeOutline(s, s.def);
      if (d) {
        const op = s.def.opacity * (s.opacity ?? 1) * layer.opacity;
        out.push(`<path d="${d}" fill="${esc(s.color)}" fill-rule="nonzero"${op < 1 ? ` fill-opacity="${r2(op)}"` : ""}${blend}/>`);
      } else {
        const b = s.bbox;
        const clip: [number, number, number, number] = [b[0] - s.size, b[1] - s.size, b[2] - b[0] + 2 * s.size, b[3] - b[1] + 2 * s.size];
        const pic = await deps.picture({ doc, files, page, dpi: STROKE_DPI, background: false, ids: [s.id], clip, kind: "png" });
        const op = (s.opacity ?? 1) * layer.opacity;
        out.push(`<image href="${dataUri(pic.bytes)}" x="${r2(clip[0])}" y="${r2(clip[1])}" width="${r2(clip[2])}" height="${r2(clip[3])}"${op < 1 ? ` opacity="${r2(op)}"` : ""}${blend}/>`);
      }
    }
  }
  for (const it of objs.top) out.push(await objectSvg(it, env, deps, 1));
  out.push("</svg>");
  return out.join("\n");
}

/** An object placed and turned on the page: its kind's SVG, or its painted picture. */
async function objectSvg(it: Item, env: SvgEnv, deps: PdfDeps, layerOpacity: number): Promise<string> {
  const [w, h] = shownSize(it);
  const k = kindOf(it);
  let body = k.svg ? k.svg(it, env) : "";
  if (!k.svg) {
    const pic = await (deps.itemPicture ?? defaultDeps.itemPicture!)(it);
    body = `<image href="${dataUri(pic.bytes, pic.kind === "jpg" ? "image/jpeg" : "image/png")}" width="${r2(w)}" height="${r2(h)}" preserveAspectRatio="none"/>`;
  }
  if (!body) return "";
  const op = it.opacity * layerOpacity;
  return `<g transform="translate(${r2(it.x)} ${r2(it.y)}) rotate(${r2(it.rot)}) translate(${r2(-w / 2)} ${r2(-h / 2)})"${op < 1 ? ` opacity="${r2(op)}"` : ""}>${body}</g>`;
}
