/**
 * Colour tokens by role (docs/DESIGN.md). Light is the default; dark shades are whole token sets,
 * so a shade is a palette swap. Built-ins register here; a plugin adds a shade the same way.
 */

export interface TokenSet {
  /** Canvas and app background. */
  paper: string;
  /** Primary text, default chrome icons. */
  graphite: string;
  /** Secondary text, inactive icons. */
  slate: string;
  /** Floating chrome surface (translucent, over a blur). */
  film: string;
  /** Hairline borders. */
  rule: string;
  /** Selection, active ring, focus. */
  strata: string;
  /** Text and icons on a `strata` fill. */
  "on-strata": string;
  /** Destructive actions and errors. */
  danger: string;
  /** Raised opaque surface: cards, inputs, buttons. */
  surface: string;
  /** Around the pages. */
  desk: string;
  /** Shadow and scrim base, "r g b" for `rgb(var(--shade-rgb) / a)`. */
  "shade-rgb": string;
}

export const LIGHT: TokenSet = {
  paper: "#F6F7F4",
  graphite: "#22282A",
  slate: "#5B6568",
  film: "rgb(233 237 235 / 0.86)",
  rule: "#D3D9D7",
  strata: "#1F6E78",
  "on-strata": "#FFFFFF",
  danger: "#A93A2A",
  surface: "#FFFFFF",
  desk: "#E3E7E4",
  "shade-rgb": "34 40 42",
};

export interface Shade {
  id: string;
  label: string;
  tokens: TokenSet;
}

const registry: Shade[] = [];

export function registerShade(id: string, label: string, tokens: TokenSet) {
  const i = registry.findIndex((s) => s.id === id);
  if (i >= 0) registry[i] = { id, label, tokens };
  else registry.push({ id, label, tokens });
}

export function shades(): Shade[] {
  return registry;
}

export function shade(id: string): TokenSet {
  return (registry.find((s) => s.id === id) ?? registry.find((s) => s.id === "dark")!).tokens;
}

registerShade("dim", "Dim", {
  paper: "#2A3134",
  graphite: "#EEF1F0",
  slate: "#B6BFC1",
  film: "rgb(52 60 64 / 0.88)",
  rule: "#4A5558",
  strata: "#7CC4CE",
  "on-strata": "#12191B",
  danger: "#FF9E96",
  surface: "#343C40",
  desk: "#22282B",
  "shade-rgb": "0 0 0",
});
registerShade("dark", "Dark", {
  paper: "#1B2022",
  graphite: "#E6EAE8",
  slate: "#A3ADB0",
  film: "rgb(38 45 48 / 0.88)",
  rule: "#3A4447",
  strata: "#5FB3BE",
  "on-strata": "#0E1416",
  danger: "#FF8A80",
  surface: "#252B2E",
  desk: "#141819",
  "shade-rgb": "0 0 0",
});
registerShade("black", "Black (AMOLED)", {
  paper: "#000000",
  graphite: "#E8ECEA",
  slate: "#9DA7AA",
  film: "rgb(18 22 24 / 0.9)",
  rule: "#2C3436",
  strata: "#56A9B4",
  "on-strata": "#000000",
  danger: "#FF7B72",
  surface: "#121618",
  desk: "#000000",
  "shade-rgb": "0 0 0",
});

/** "#RGB", "#RRGGBB" or "rgb(r g b / a)" as [r, g, b, a], channels 0–255, alpha 0–1. */
export function parseColor(c: string): [number, number, number, number] {
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[/,]\s*([\d.]+))?\s*\)$/.exec(c.trim());
  if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  let h = c.trim().replace(/^#/, "");
  if (h.length === 3) h = [...h].map((x) => x + x).join("");
  const n = Number.parseInt(h.slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
}

function luminance([r, g, b]: number[]): number {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** Composites a translucent colour over an opaque ground. */
function over(c: string, ground: string): number[] {
  const [r, g, b, a] = parseColor(c);
  const [R, G, B] = parseColor(ground);
  return [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)];
}

/** WCAG contrast ratio of `fg` on `bg`; a translucent `bg` (film) sits over `ground` first. */
export function contrast(fg: string, bg: string, ground = "#FFFFFF"): number {
  const back = over(bg, ground);
  const a = luminance(over(fg, rgbString(back)));
  const b = luminance(back);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function rgbString([r, g, b]: number[]): string {
  return `rgb(${r} ${g} ${b})`;
}

/**
 * Accent colours. Teal is Strata's own and keeps each shade's hand-tuned value; the others are one
 * hue each, fitted to the theme by `withAccent` so text on and in them stays readable.
 * "system" follows the wallpaper (Android 12+) or the Windows accent colour.
 */
export const ACCENTS: [id: string, label: string, hex: string][] = [
  ["teal", "Teal", "#1F6E78"],
  ["cobalt", "Cobalt", "#2450A8"],
  ["moss", "Moss", "#4F7A2E"],
  ["vermilion", "Vermilion", "#C8412E"],
  ["ochre", "Ochre", "#9A6B12"],
  ["plum", "Plum", "#7A3B6E"],
  ["graphite", "Graphite", "#3D4548"],
];

function mix([r, g, b]: number[], [R, G, B]: number[], t: number): string {
  const c = (a: number, b: number) => Math.round(a + (b - a) * t).toString(16).padStart(2, "0");
  return `#${c(r, R)}${c(g, G)}${c(b, B)}`.toUpperCase();
}

/** Moves `hex` toward black (light theme) or white (dark theme) until it reads at 4.5:1 on `ground`. */
export function fitAccent(hex: string, ground: string, dark: boolean): string {
  const from = parseColor(hex);
  const to = dark ? [255, 255, 255] : [0, 0, 0];
  for (let t = 0; t <= 1; t += 0.05) {
    const c = mix(from, to, t);
    if (contrast(c, ground) >= 4.5) return c;
  }
  return mix(from, to, 1);
}

/** The token set with `hex` as its accent; `null` keeps the set's own (Teal). */
export function withAccent(tokens: TokenSet, hex: string | null, dark: boolean): TokenSet {
  if (!hex) return tokens;
  const strata = fitAccent(hex, tokens.paper, dark);
  // White or the shade's ground on the accent, whichever reads better.
  const on = contrast("#FFFFFF", strata) >= contrast(tokens.paper, strata) ? "#FFFFFF" : tokens.paper;
  return { ...tokens, strata, "on-strata": on };
}
