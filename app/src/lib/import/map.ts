/** Shared pieces for importers: building strokes and pages from other apps' data. */
import { LEGACY, brushSets, DEFAULT_SET_ID } from "../brush/defaults";
import type { BrushDef } from "../brush/def";
import { buildStroke, POINT_STRIDE, type Stroke } from "../ink/stroke";
import type { PressureSpec } from "../ink/pressure";
import type { NoteDoc } from "../doc/note";
import { sha256 } from "../brush/assets";

/** Other apps store pressure as width already: map it straight through. */
export const LINEAR: PressureSpec = { kind: "exp", k: 0 };

export type Tool = "pen" | "highlighter" | "pencil";

function defaultBrush(id: string): BrushDef | undefined {
  return brushSets().find((s) => s.id === DEFAULT_SET_ID)?.brushes.find((b) => b.id === id)?.def;
}

/** The Strata brush closest to another app's tool. */
export function brushFor(tool: Tool): BrushDef {
  if (tool === "highlighter") return defaultBrush("highlighter") ?? LEGACY.marker;
  if (tool === "pencil") return defaultBrush("pencil-hb") ?? LEGACY.pencil;
  return LEGACY.pen;
}

/** Per-point widths as one size (the widest) and pressures relative to it. */
export function widthsToPressure(widths: number[]): { size: number; pressures: number[] } {
  const size = widths.reduce((a, b) => Math.max(a, b), -Infinity);
  return { size, pressures: widths.map((w) => (size > 0 ? w / size : 1)) };
}

/** A stroke from points `[x, y, pressure]` in world units (CSS px); `like` lends its brush. */
export function strokeFrom(o: { points: [number, number, number][]; color: string; size: number; tool: Tool; layer?: string; opacity?: number; like?: Stroke }): Stroke {
  const pts: number[] = [];
  o.points.forEach(([x, y, p], i) => pts.push(x, y, p, 0, 0, i * 8));
  if (pts.length === POINT_STRIDE) pts.push(o.points[0][0] + 0.01, o.points[0][1], o.points[0][2], 0, 0, 8); // a dot
  return buildStroke({ id: crypto.randomUUID(), brush: "", def: o.like?.def ?? brushFor(o.tool), color: o.color.toUpperCase(), size: o.size, pressure: o.like?.pressure ?? LINEAR, points: pts, layer: o.layer, opacity: o.opacity ?? o.like?.opacity });
}

/** "#RRGGBBAA" / "#RGB" / "#RRGGBB" → "#RRGGBB" and alpha 0–1. */
export function hexColor(c: string): { color: string; alpha: number } {
  let h = c.trim().replace(/^#/, "");
  if (h.length === 3) h = [...h].map((x) => x + x).join("");
  const alpha = h.length === 8 ? Number.parseInt(h.slice(6, 8), 16) / 255 : 1;
  return { color: `#${h.slice(0, 6).toUpperCase()}`, alpha };
}

/** An ARGB integer (Saber, Android) → "#RRGGBB" and alpha. */
export function argbColor(n: number): { color: string; alpha: number } {
  const v = n >>> 0;
  return { color: `#${(v & 0xffffff).toString(16).padStart(6, "0").toUpperCase()}`, alpha: (v >>> 24) / 255 };
}

export interface ImportReport {
  pages: number;
  skipped: number;
  notes: string[];
}

/** What the user is told after an import. */
export function report(r: ImportReport): string {
  const head = `Imported ${r.pages} page${r.pages === 1 ? "" : "s"}`;
  const skip = r.skipped ? `; skipped ${r.skipped} item${r.skipped === 1 ? "" : "s"} Strata can't show yet.` : ".";
  return [head + skip, ...r.notes].join(" ");
}

/** Inflates gzip bytes; bytes without the gzip mark are returned as they are. */
export async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const s = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** Base64 to bytes (whitespace allowed). */
export function fromBase64(b64: string): Uint8Array {
  const s = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** "png" or "jpg" by the bytes' signature; null for anything else. */
export function imageExt(b: Uint8Array): "png" | "jpg" | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8) return "jpg";
  return null;
}

/** Adds a picture to a page (centre-based item); returns false when the bytes aren't PNG or JPEG. */
export async function addPicture(doc: NoteDoc, files: Map<string, Uint8Array>, page: number, bytes: Uint8Array, r: { x: number; y: number; w: number; h: number }, layer?: string): Promise<boolean> {
  const ext = imageExt(bytes);
  if (!ext || r.w <= 0 || r.h <= 0) return false;
  const asset = await sha256(bytes);
  files.set(`assets/${asset}.${ext}`, bytes);
  doc.addItem(page, { kind: "image", asset, ext, x: r.x + r.w / 2, y: r.y + r.h / 2, w: r.w, h: r.h, rot: 0, opacity: 1, layer });
  return true;
}

/** Adds a one-style text box whose top-left is (x, y); size in world units. */
export function addText(doc: NoteDoc, page: number, text: string, o: { x: number; y: number; size: number; color: string; font?: string; layer?: string; w?: number }) {
  const lines = text.split("\n");
  const w = o.w ?? Math.max(40, Math.max(...lines.map((l) => l.length)) * o.size * 0.55);
  const h = lines.length * o.size * 1.3;
  const f = (o.font ?? "").toLowerCase();
  const font = /mono|courier|consol/.test(f) ? "mono" : /serif|times|georgia/.test(f) && !/sans/.test(f) ? "serif" : "sans";
  doc.addItem(page, { kind: "text", text, style: { font, size: o.size, color: o.color, align: "left", bold: false, italic: false }, x: o.x + w / 2, y: o.y + h / 2, w, h, rot: 0, opacity: 1, layer: o.layer });
}

/** The first characters of (possibly gzipped) bytes, for format sniffing. */
export async function headText(bytes: Uint8Array, n = 512): Promise<string> {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const r = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const { value } = await r.read();
    void r.cancel().catch(() => {});
    return new TextDecoder().decode((value ?? new Uint8Array()).slice(0, n));
  }
  return new TextDecoder().decode(bytes.slice(0, n));
}
