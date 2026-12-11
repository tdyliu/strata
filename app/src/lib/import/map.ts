/** Shared pieces for importers: building strokes and pages from other apps' data. */
import { LEGACY, brushSets, DEFAULT_SET_ID } from "../brush/defaults";
import type { BrushDef } from "../brush/def";
import { buildStroke, POINT_STRIDE, type Stroke } from "../ink/stroke";
import type { PressureSpec } from "../ink/pressure";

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
  const size = Math.max(...widths);
  return { size, pressures: widths.map((w) => (size > 0 ? w / size : 1)) };
}

/** A stroke from points `[x, y, pressure]` in world units (CSS px). */
export function strokeFrom(o: { points: [number, number, number][]; color: string; size: number; tool: Tool; layer?: string; opacity?: number }): Stroke {
  const pts: number[] = [];
  o.points.forEach(([x, y, p], i) => pts.push(x, y, p, 0, 0, i * 8));
  if (pts.length === POINT_STRIDE) pts.push(o.points[0][0] + 0.01, o.points[0][1], o.points[0][2], 0, 0, 8); // a dot
  return buildStroke({ id: crypto.randomUUID(), brush: "", def: brushFor(o.tool), color: o.color.toUpperCase(), size: o.size, pressure: LINEAR, points: pts, layer: o.layer, opacity: o.opacity });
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
