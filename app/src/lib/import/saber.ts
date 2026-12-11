/**
 * Saber (.sbn2): a BSON document. Pages ("z") with size ("w", "h"), strokes ("s": points packed as
 * Float32 x, y, pressure; colour "c" as ARGB) and typed text ("q", a Quill delta). Pictures live in
 * separate files next to the note, so a lone .sbn2 has none. Checked against Saber's source
 * (note format version 19) on 2026-12-10.
 */
import { NoteDoc } from "../doc/note";
import type { Stroke } from "../ink/stroke";
import { readBson, type BsonValue } from "./bson";
import { addText, argbColor, report, strokeFrom, type ImportReport, type Tool } from "./map";
import { registerImporter } from "./registry";

type Obj = Record<string, BsonValue>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array);
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);

const PATTERNS: Record<string, string> = { lined: "lined", college: "lined", collegeRtl: "lined", grid: "grid", dots: "dots", staffs: "music", cornell: "cornell" };

/** One point: packed Float32 [x, y, pressure?] (v13+) or an {x, y, p} map (older). */
function point(v: BsonValue): [number, number, number] | null {
  if (v instanceof Uint8Array && v.length >= 8) {
    const f = new Float32Array(v.buffer.slice(v.byteOffset, v.byteOffset + (v.length - (v.length % 4))));
    return [f[0], f[1], f.length > 2 && Number.isFinite(f[2]) ? f[2] : 0.5];
  }
  if (isObj(v)) return [num(v.x, NaN), num(v.y, NaN), num(v.p, 0.5)];
  return null;
}

export async function importSaber(bytes: Uint8Array): Promise<{ doc: NoteDoc; files: Map<string, Uint8Array>; notice: string }> {
  let root: Obj;
  try {
    root = readBson(bytes);
  } catch (e) {
    throw new Error(`This isn't a Saber note, or it is damaged (sbn2): ${e instanceof Error ? e.message : e}`);
  }
  const pages = Array.isArray(root.z) ? root.z.filter(isObj) : [];
  if (!pages.length) throw new Error("The Saber note has no pages (sbn2).");
  const rep: ImportReport = { pages: pages.length, skipped: 0, notes: [] };
  const template = PATTERNS[String(root.p)] ?? "blank";
  const doc = NoteDoc.create({
    paper: "custom",
    w: num(pages[0].w, 1000),
    h: num(pages[0].h, 1400),
    color: typeof root.b === "number" ? argbColor(root.b).color : "#FFFFFF",
    template,
  });
  for (let i = 0; i < pages.length; i++) {
    const pg = pages[i];
    if (i > 0) doc.addPage(i, template);
    const strokes: Stroke[] = [];
    for (const s of Array.isArray(pg.s) ? pg.s : []) {
      if (!isObj(s)) continue;
      const pts = (Array.isArray(s.p) ? s.p : []).map(point).filter((p): p is [number, number, number] => !!p && Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (!pts.length) {
        rep.skipped++;
        continue;
      }
      if (s.pe === false) pts.forEach((p) => (p[2] = 1));
      const ty = String(s.ty ?? "").toLowerCase();
      const tool: Tool = ty.includes("highlighter") ? "highlighter" : ty.includes("pencil") ? "pencil" : "pen";
      strokes.push(strokeFrom({ points: pts, color: argbColor(num(s.c, 0xff000000)).color, size: num(s.s ?? s.size, 10), tool }));
    }
    if (strokes.length) doc.addStrokes(i, strokes);
    rep.skipped += Array.isArray(pg.i) ? pg.i.length : 0;
    if (pg.b) rep.skipped++;
    if (Array.isArray(pg.q)) {
      const text = pg.q.map((op) => (isObj(op) && typeof op.insert === "string" ? op.insert : "")).join("").replace(/\n+$/, "");
      if (text.trim()) addText(doc, i, text, { x: 40, y: 40, size: 20, color: "#22282A", w: num(pg.w, 1000) - 80 });
    }
  }
  if (rep.skipped && pages.some((p) => Array.isArray(p.i) && p.i.length))
    rep.notes.push("Saber keeps pictures in separate files, so they didn't come with this note.");
  doc.undo.clear();
  return { doc, files: new Map(), notice: report(rep) };
}

registerImporter({ id: "sbn2", label: "Saber", exts: ["sbn2"], run: (b) => importSaber(b), sniff: async (b) => {
    try {
      return Array.isArray(readBson(b).z);
    } catch {
      return false;
    }
  } });
