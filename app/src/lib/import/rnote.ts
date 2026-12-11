/**
 * Rnote (.rnote): gzipped JSON {version, data: {engine_snapshot}}. Brush strokes (start + segments,
 * each element {pos: [x, y], pressure}), text strokes and the document format come in; shapes and
 * pictures are counted as skipped. Fixed-size documents split into pages by the format height.
 * Format 0.15 checked against Rnote's source on 2026-12-10; 0.5–0.14 differ only in transforms.
 */
import { NoteDoc } from "../doc/note";
import type { PaperKind } from "../doc/paper";
import type { Stroke } from "../ink/stroke";
import { addText, gunzip, headText, report, strokeFrom, type ImportReport } from "./map";
import { registerImporter } from "./registry";

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);

const PATTERNS: Record<string, string> = { lines: "lined", grid: "grid", dots: "dots", isometric_grid: "grid", isometric_dots: "dots" };
const LAYOUTS: Record<string, PaperKind> = { fixed_size: "custom", continuous_vertical: "endless", endless_vertical: "endless", semi_infinite: "infinite", infinite: "infinite" };

/** Rnote colours are {r, g, b, a} in 0..1. */
function rgb(c: unknown): string {
  const o = obj(c);
  const h = (v: unknown) => Math.round(Math.min(1, Math.max(0, num(v, 0))) * 255).toString(16).padStart(2, "0").toUpperCase();
  return `#${h(o.r)}${h(o.g)}${h(o.b)}`;
}

/** Every element of a pen path: the start, then each segment's end (and its control points' ends). */
function elements(path: J): { pos: [number, number]; pressure: number }[] {
  const out: { pos: [number, number]; pressure: number }[] = [];
  const add = (e: unknown) => {
    const o = obj(e);
    const p = o.pos as unknown;
    const [x, y] = Array.isArray(p) ? p : [obj(p).x, obj(p).y];
    if (Number.isFinite(x) && Number.isFinite(y)) out.push({ pos: [x as number, y as number], pressure: num(o.pressure, 0.5) });
  };
  add(path.start);
  for (const s of Array.isArray(path.segments) ? path.segments : []) {
    const seg = Object.values(obj(s))[0];
    add(obj(seg).end);
  }
  return out;
}

export async function importRnote(bytes: Uint8Array): Promise<{ doc: NoteDoc; files: Map<string, Uint8Array>; notice: string }> {
  let wrap: J;
  try {
    wrap = obj(JSON.parse(new TextDecoder().decode(await gunzip(bytes))));
  } catch {
    throw new Error("This isn't an Rnote file, or it is damaged (rnote).");
  }
  const ver = String(wrap.version ?? "").split(".").map(Number);
  if (!Number.isFinite(ver[0]) || !Number.isFinite(ver[1]) || (ver[0] === 0 && ver[1] < 5)) throw new Error("This isn't an Rnote file Strata can read (rnote).");
  if (ver[0] !== 0) throw new Error(`This file is from a newer Rnote (${wrap.version}) than Strata can read.`);
  const snap = obj(obj(wrap.data).engine_snapshot);
  const docJ = obj(snap.document);
  const cfg = obj(docJ.config);
  const fmt = obj(cfg.format ?? docJ.format);
  const bg = obj(cfg.background ?? docJ.background);
  const layout = String(cfg.layout ?? docJ.layout ?? "infinite");
  const paper = LAYOUTS[layout] ?? "infinite";
  const w = num(fmt.width, 1123);
  const h = num(fmt.height, 1587);
  const template = PATTERNS[String(bg.pattern)] ?? "blank";
  const fixed = paper === "custom";
  if (!(w >= 1 && w <= 30000 && h >= 1 && h <= 30000)) throw new Error("The Rnote file is damaged (rnote): bad page size.");
  const pageCount = fixed ? Math.min(2000, Math.max(1, Math.round(num(docJ.height, h) / h))) : 1;
  const doc = NoteDoc.create({ paper, w, h, color: bg.color ? rgb(bg.color) : "#FFFFFF", template });
  for (let i = 1; i < pageCount; i++) doc.addPage(i, template);
  const rep: ImportReport = { pages: pageCount, skipped: 0, notes: [] };
  const perPage: Stroke[][] = Array.from({ length: pageCount }, () => []);
  const pageOf = (y: number) => (fixed ? Math.min(pageCount - 1, Math.max(0, Math.floor(y / h))) : 0);
  for (const slot of Array.isArray(snap.stroke_components) ? snap.stroke_components : []) {
    const v = obj(slot).value ?? slot;
    if (!v) continue;
    const [kind, body] = Object.entries(obj(v))[0] ?? [];
    const b = obj(body);
    if (kind === "brushstroke") {
      const els = elements(obj(b.path));
      const [styleKind, so] = Object.entries(obj(b.style))[0] ?? ["smooth", {}];
      const opts = obj(so);
      if (!els.length) {
        rep.skipped++;
        continue;
      }
      const pg = pageOf(els[0].pos[1]);
      const dy = pg * h;
      perPage[pg].push(
        strokeFrom({
          points: els.map((e) => [e.pos[0], e.pos[1] - dy, e.pressure]),
          color: rgb(opts.stroke_color ?? { r: 0, g: 0, b: 0 }),
          size: num(opts.stroke_width, 2),
          tool: styleKind === "textured" ? "pencil" : "pen",
          opacity: num(obj(opts.stroke_color).a, 1),
        }),
      );
    } else if (kind === "textstroke") {
      const a = (b.affine ?? obj(b.transform).affine) as unknown;
      const m = Array.isArray(a) ? (a as number[]) : [];
      const x = num(m.length === 6 ? m[4] : m[6], 0);
      const y = num(m.length === 6 ? m[5] : m[7], 0);
      const ts = obj(b.text_style);
      const pg = pageOf(y);
      addText(doc, pg, String(b.text ?? ""), { x, y: y - pg * h, size: num(ts.font_size, 32), color: rgb(ts.color), font: String(ts.font_family ?? "") });
    } else rep.skipped++;
  }
  perPage.forEach((s, i) => s.length && doc.addStrokes(i, s));
  doc.undo.clear();
  return { doc, files: new Map(), notice: report(rep) };
}

registerImporter({ id: "rnote", label: "Rnote", exts: ["rnote"], run: (b) => importRnote(b), sniff: async (b) => b[0] === 0x1f && /^\s*\{\s*"version"/.test(await headText(b)) });
