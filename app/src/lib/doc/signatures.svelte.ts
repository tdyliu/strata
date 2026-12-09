/**
 * Saved signatures: strokes captured once on the signature pad, placed on any page later.
 * Kept in localStorage (this device only), newest first, at most 8.
 */
import { normalize, type BrushDef } from "../brush/def";
import { POINT_STRIDE, buildStroke, type Stroke } from "../ink/stroke";
import type { PressureSpec } from "../ink/pressure";

export const MAX_SIGNATURES = 8;
const KEY = "strata.signatures";

export interface SigStroke {
  def: BrushDef;
  color: string;
  size: number;
  pressure: PressureSpec;
  points: number[];
}

export interface Signature {
  id: string;
  strokes: { brush: BrushDef; color: string; size: number; pressure: PressureSpec; points: string }[];
  w: number;
  h: number;
}

const b64 = (pts: number[]) => btoa(String.fromCharCode(...new Uint8Array(new Float32Array(pts).buffer)));
const unb64 = (s: string) => Array.from(new Float32Array(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)).buffer));

export function loadSignatures(store: Storage = localStorage): Signature[] {
  try {
    const v = JSON.parse(store.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((s) => s && typeof s.id === "string" && Array.isArray(s.strokes)) : [];
  } catch {
    return [];
  }
}

/** Saves strokes as a signature, moved so its box starts at 0,0. */
export function saveSignature(strokes: SigStroke[], store: Storage = localStorage): Signature {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes)
    for (let i = 0; i < s.points.length; i += POINT_STRIDE) {
      x0 = Math.min(x0, s.points[i]);
      y0 = Math.min(y0, s.points[i + 1]);
      x1 = Math.max(x1, s.points[i]);
      y1 = Math.max(y1, s.points[i + 1]);
    }
  const shift = (p: number[]) => p.map((v, i) => (i % POINT_STRIDE === 0 ? v - x0 : i % POINT_STRIDE === 1 ? v - y0 : v));
  const sig: Signature = {
    id: crypto.randomUUID(),
    strokes: strokes.map((s) => ({ brush: s.def, color: s.color, size: s.size, pressure: s.pressure, points: b64(shift(s.points)) })),
    w: x1 - x0,
    h: y1 - y0,
  };
  store.setItem(KEY, JSON.stringify([sig, ...loadSignatures(store)].slice(0, MAX_SIGNATURES)));
  return sig;
}

export function removeSignature(id: string, store: Storage = localStorage) {
  store.setItem(KEY, JSON.stringify(loadSignatures(store).filter((s) => s.id !== id)));
}

/** The signature's strokes with their top-left at `at` (page-local world units). */
export function signatureStrokes(sig: Signature, at: [number, number], scale = 1): Stroke[] {
  return sig.strokes.map((s) => {
    const def = normalize(s.brush) ?? normalize({ v: 1, name: "Pen" })!;
    const points = unb64(s.points).map((v, i) => (i % POINT_STRIDE === 0 ? at[0] + v * scale : i % POINT_STRIDE === 1 ? at[1] + v * scale : v));
    return buildStroke({ id: crypto.randomUUID(), brush: "", def, color: s.color, size: s.size * scale, pressure: s.pressure, points });
  });
}
