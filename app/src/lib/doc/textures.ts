/**
 * Paper textures: a tint plus a pattern, made here as a small seamless tile (no image files to
 * ship). The renderer repeats the tile across textured pages; exports draw the same tile, so the
 * paper prints as it shows. Built-ins register below; a plugin adds a texture the same way.
 */

import { encodePng } from "./png";

/** Tile edge, px (world units at 100%). */
export const TILE = 512;

export interface PaperTexture {
  id: string;
  label: string;
  /** Average colour; the page's stored paper colour when this texture is picked. */
  tint: string;
  /** Per-pixel change to the tint, about zero on average. `x`, `y` in 0..TILE. */
  shade(x: number, y: number, n: Noise): [number, number, number];
}

/** Seamless value noise over the tile: `at(period, x, y)` in 0..1, `period` cells per tile edge. */
export interface Noise {
  at(period: number, x: number, y: number, seed?: number): number;
  /** A repeatable per-pixel random number, 0..1. */
  hash(x: number, y: number, seed?: number): number;
}

const registry: PaperTexture[] = [];

export function registerTexture(t: PaperTexture) {
  const i = registry.findIndex((r) => r.id === t.id);
  if (i >= 0) registry[i] = t;
  else registry.push(t);
}

export function textures(): PaperTexture[] {
  return registry;
}

export function textureOf(id: string | undefined): PaperTexture | undefined {
  return id ? registry.find((t) => t.id === id) : undefined;
}

/** Dark pages flip only "None" paper (plain white, no texture). */
export function isFlippable(color: string, texture?: string): boolean {
  return color.toUpperCase() === "#FFFFFF" && !texture;
}

function mulberry(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNoise(): Noise {
  const lattices = new Map<string, Float32Array>();
  const lattice = (period: number, seed: number) => {
    const k = `${period}:${seed}`;
    let l = lattices.get(k);
    if (!l) {
      const r = mulberry(period * 7919 + seed * 104729);
      l = Float32Array.from({ length: period * period }, r);
      lattices.set(k, l);
    }
    return l;
  };
  const smooth = (t: number) => t * t * (3 - 2 * t);
  return {
    at(period, x, y, seed = 1) {
      const l = lattice(period, seed);
      const cell = TILE / period;
      const gx = x / cell, gy = y / cell;
      const x0 = Math.floor(gx), y0 = Math.floor(gy);
      const fx = smooth(gx - x0), fy = smooth(gy - y0);
      const i = (a: number, b: number) => l[(((b % period) + period) % period) * period + (((a % period) + period) % period)];
      const top = i(x0, y0) + (i(x0 + 1, y0) - i(x0, y0)) * fx;
      const bot = i(x0, y0 + 1) + (i(x0 + 1, y0 + 1) - i(x0, y0 + 1)) * fx;
      return top + (bot - top) * fy;
    },
    hash(x, y, seed = 1) {
      let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed, 2246822519);
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    },
  };
}

const cache = new Map<string, Uint8ClampedArray>();

/** The tile's RGBA pixels (TILE × TILE), the same on every run. */
export function textureData(id: string): Uint8ClampedArray {
  let d = cache.get(id);
  if (d) return d;
  const t = textureOf(id);
  d = new Uint8ClampedArray(TILE * TILE * 4);
  const n = Number.parseInt((t?.tint ?? "#FFFFFF").slice(1), 16);
  const base = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  const noise = makeNoise();
  for (let y = 0; y < TILE; y++)
    for (let x = 0; x < TILE; x++) {
      const s = t ? t.shade(x, y, noise) : [0, 0, 0];
      const o = (y * TILE + x) * 4;
      d[o] = base[0] + s[0];
      d[o + 1] = base[1] + s[1];
      d[o + 2] = base[2] + s[2];
      d[o + 3] = 255;
    }
  cache.set(id, d);
  return d;
}

const tiles = new Map<string, OffscreenCanvas | HTMLCanvasElement>();

/** The tile as a canvas, for patterns (thumbnails, exports) and the renderer's texture upload. */
export function textureTile(id: string): OffscreenCanvas | HTMLCanvasElement {
  let c = tiles.get(id);
  if (c) return c;
  c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(TILE, TILE) : Object.assign(document.createElement("canvas"), { width: TILE, height: TILE });
  const ctx = c.getContext("2d") as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  ctx.putImageData(new ImageData(new Uint8ClampedArray(textureData(id)), TILE, TILE), 0, 0);
  tiles.set(id, c);
  return c;
}

const grey = (v: number): [number, number, number] => [v, v, v];
const fbm = (n: Noise, x: number, y: number, periods: number[], seed = 1) => {
  let v = 0, w = 0, a = 1;
  for (const p of periods) {
    v += n.at(p, x, y, seed + p) * a;
    w += a;
    a *= 0.5;
  }
  return v / w;
};

registerTexture({
  id: "crumpled",
  label: "Crumpled",
  tint: "#F1EFEA",
  // Creases: ridges where low-frequency noise crosses its middle, lit from one side.
  shade(x, y, n) {
    // Two crease networks at different scales; a crease is bright on one side, shadowed on the other.
    const c1 = 1 - Math.abs(2 * fbm(n, x, y, [4, 8, 16]) - 1);
    const c2 = 1 - Math.abs(2 * fbm(n, x, y, [8, 16, 32], 5) - 1);
    const crease = c1 ** 6 * 0.7 + c2 ** 8 * 0.5;
    const side = fbm(n, x + 3, y + 3, [4, 8, 16]) - fbm(n, x, y, [4, 8, 16]);
    const light = fbm(n, x, y, [4, 8], 9) - 0.5;
    return grey(side * 600 * crease - crease * 10 + light * 14 + (n.at(64, x, y) - 0.5) * 4);
  },
});
registerTexture({
  id: "kraft",
  label: "Kraft",
  tint: "#C9A77C",
  // Short fibres: noise fine across, coarse along, plus a little speckle.
  shade(x, y, n) {
    const fibre = (n.at(128, x, y, 3) * 0.6 + n.at(32, x, y, 4) * 0.4 - 0.5) * 26;
    const speck = n.hash(x, y, 5) > 0.995 ? -30 : 0;
    const v = fibre + speck + (fbm(n, x, y, [4, 8]) - 0.5) * 10;
    return [v, v * 0.9, v * 0.75];
  },
});
registerTexture({
  id: "recycled",
  label: "Recycled",
  tint: "#ECEAE3",
  // Off-white with sparse dark and coloured specks.
  shade(x, y, n) {
    const h = n.hash(x >> 1, y >> 1, 7);
    const base = (fbm(n, x, y, [8, 32]) - 0.5) * 8;
    if (h > 0.996) return grey(base - 70);
    if (h > 0.992) return [base - 20, base - 10, base - 35];
    return grey(base);
  },
});
registerTexture({
  id: "parchment",
  label: "Parchment",
  tint: "#ECDDBD",
  // Warm blotches, darker at their hearts.
  shade(x, y, n) {
    const v = (fbm(n, x, y, [4, 8, 16, 32], 11) - 0.5) * 40;
    return [v * 0.8, v, v * 1.3];
  },
});
registerTexture({
  id: "linen",
  label: "Linen",
  tint: "#EEECE5",
  // Fine weave: threads across and down, each thread a little uneven.
  shade(x, y, n) {
    const across = Math.sin((2 * Math.PI * x) / 4) * (0.5 + n.at(64, x, y, 13));
    const down = Math.sin((2 * Math.PI * y) / 4) * (0.5 + n.at(64, x, y, 17));
    return grey((across + down) * 4 + (n.at(16, x, y) - 0.5) * 6);
  },
});

const pngs = new Map<string, Promise<Uint8Array>>();

/** The tile as PNG bytes, for exports (PDF, SVG). */
export function texturePng(id: string): Promise<Uint8Array> {
  let p = pngs.get(id);
  if (!p) pngs.set(id, (p = encodePng(textureData(id), TILE, TILE)));
  return p;
}
