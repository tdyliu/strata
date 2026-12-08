/** Colour maths, palettes and the recent-colours store. */

export type RGB = [number, number, number];
/** Hue 0–360, saturation and lightness 0–100. */
export type HSL = [number, number, number];

export interface Palette {
  id: string;
  name: string;
  colors: string[];
}

/** The rail's inks (DESIGN.md), name by hex. */
export const INKS = [
  ["#22282A", "Graphite"],
  ["#2450A8", "Cobalt"],
  ["#C8412E", "Vermilion"],
  ["#4F7A2E", "Moss"],
  ["#C99A2E", "Ochre"],
  ["#F2D43A", "Highlighter yellow"],
] as const;

export function parseHex(s: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return `#${h.toUpperCase()}`;
}

export function hexToRgb(hex: string): RGB | null {
  const h = parseHex(hex);
  if (!h) return null;
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(rgb: RGB): string {
  return `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

export function rgbToHsl([r, g, b]: RGB): HSL {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l * 100];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60) % 360, s * 100, l * 100];
}

export function hslToRgb([h, s, l]: HSL): RGB {
  s /= 100;
  l /= 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
  return [f(0) * 255, f(8) * 255, f(4) * 255].map(Math.round) as RGB;
}

const builtIn = new Map<string, Palette>([["ink", { id: "ink", name: "Ink", colors: INKS.map(([h]) => h) }]]);

/** Adds a palette for every picker (plugins, later phases). */
export function registerPalette(p: Palette) {
  builtIn.set(p.id, { ...p, colors: p.colors.map((c) => parseHex(c) ?? c) });
}

export function palettes(): Palette[] {
  return [...builtIn.values()];
}

const KEY = "strata.colors";
const MAX_RECENT = 12;

/** Recent colours and the user's own palettes, saved in localStorage. */
export class ColorStore {
  recents: string[] = $state([]);
  user: Palette[] = $state([]);

  constructor() {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}");
      if (Array.isArray(saved.recents)) this.recents = saved.recents.filter((c: unknown) => typeof c === "string").slice(0, MAX_RECENT);
      if (Array.isArray(saved.user)) this.user = saved.user;
    } catch {
      /* fresh start */
    }
  }

  private save() {
    localStorage.setItem(KEY, JSON.stringify({ recents: this.recents, user: this.user }));
  }

  pushRecent(hex: string) {
    const h = parseHex(hex);
    if (!h) return;
    this.recents = [h, ...this.recents.filter((c) => c !== h)].slice(0, MAX_RECENT);
    this.save();
  }

  addPalette(name: string): string {
    const id = crypto.randomUUID();
    this.user = [...this.user, { id, name, colors: [] }];
    this.save();
    return id;
  }

  private edit(id: string, fn: (p: Palette) => Palette) {
    this.user = this.user.map((p) => (p.id === id ? fn(p) : p));
    this.save();
  }

  renamePalette(id: string, name: string) {
    this.edit(id, (p) => ({ ...p, name }));
  }

  addColor(id: string, hex: string) {
    const h = parseHex(hex);
    if (h) this.edit(id, (p) => (p.colors.includes(h) ? p : { ...p, colors: [...p.colors, h] }));
  }

  removeColor(id: string, hex: string) {
    this.edit(id, (p) => ({ ...p, colors: p.colors.filter((c) => c !== hex) }));
  }

  deletePalette(id: string) {
    this.user = this.user.filter((p) => p.id !== id);
    this.save();
  }
}
