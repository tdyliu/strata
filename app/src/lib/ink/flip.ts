/**
 * Dark pages: in dark theme, "None" paper shows dark and its ink is shown with its lightness
 * flipped (hue kept), so black writing reads as near-white. Display only: stored colours and
 * exports never change.
 */

/** Hue (degrees), saturation and lightness (0–1) of "#RRGGBB". */
export function hsl(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function hex(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return "#" + [f(0), f(8), f(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
}

/** The colour ink shows in on a flipped page: lightness L becomes 1 − L. */
export function flipInk(color: string): string {
  const [h, s, l] = hsl(color);
  return hex(h, s, 1 - l);
}

type Factor = "ONE" | "ONE_MINUS_SRC_ALPHA" | "DST_COLOR" | "ONE_MINUS_SRC_COLOR";

/**
 * Blend factors for compositing a stroke (premultiplied). Highlighters multiply on light paper;
 * on a flipped page they screen instead, so yellow stays yellow over dark paper and light text
 * under it stays readable. A translucent layer's group starts empty, where either would lose the
 * stroke, so it draws normally there.
 */
export function blendFor(blend: "normal" | "multiply", flip: boolean, groupStart: boolean): [Factor, Factor] {
  if (blend !== "multiply" || groupStart) return ["ONE", "ONE_MINUS_SRC_ALPHA"];
  return flip ? ["ONE", "ONE_MINUS_SRC_COLOR"] : ["DST_COLOR", "ONE_MINUS_SRC_ALPHA"];
}

/** The colour a stroke draws in: flipped on dark pages, except highlighters (screening lightens them). */
export function inkColor(color: string, flip: boolean, blend: "normal" | "multiply"): string {
  return flip && blend !== "multiply" ? flipInk(color) : color;
}
