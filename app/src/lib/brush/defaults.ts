import { normalize, type BrushDef } from "./def";

const LINEAR = { kind: "exp", k: 0 } as const;
const byPressure = (min: number) => ({ input: "pressure", curve: LINEAR, min });

/** The three v0.3 brushes, rebuilt as BrushDefs. Strokes saved with brush "pen" | "pencil" | "marker" use these. */
export const LEGACY: Record<"pen" | "pencil" | "marker", BrushDef> = {
  pen: normalize({ v: 1, name: "Pen", spacing: 0.08, dynamics: { size: byPressure(0.2) } })!,
  pencil: normalize({
    v: 1,
    name: "Pencil",
    spacing: 0.12,
    tiltWiden: 0.8,
    grain: { strength: 0.55, mode: "moving", scale: 1 },
    dynamics: { size: byPressure(0.7), opacity: byPressure(0.2) },
  })!,
  marker: normalize({ v: 1, name: "Marker", spacing: 0.08, opacity: 0.5, blend: "multiply" })!,
};

export interface BrushSet {
  id: string;
  name: string;
  brushes: { id: string; def: BrushDef }[];
}

const sets = new Map<string, BrushSet>();

/** Adds a brush set, or replaces the one with the same id. Built-ins use this too, as a plugin would. */
export function registerBrushSet(set: BrushSet): void {
  sets.set(set.id, set);
}

export function brushSets(): readonly BrushSet[] {
  return [...sets.values()];
}

export const DEFAULT_SET_ID = "strata.default";

const tilt = { input: "tilt", curve: LINEAR, min: 0 };
const pencil = (name: string, flow: number, grain: number, size: number, widen: number) => ({
  name,
  spacing: 0.12,
  flow,
  tiltWiden: widen,
  grain: { strength: grain, mode: "moving", scale: 1.2 },
  dynamics: { size: byPressure(0.6), opacity: byPressure(0.1) },
  size: { min: 0.5, max: 30, default: size },
});
const DEFAULTS: [string, object][] = [
  ["pencil-2h", pencil("Pencil 2H", 0.55, 0.6, 2, 0.6)],
  ["pencil-hb", pencil("Pencil HB", 0.72, 0.55, 3, 0.8)],
  ["pencil-2b", pencil("Pencil 2B", 0.85, 0.5, 4, 0.9)],
  ["pencil-4b", pencil("Pencil 4B", 0.94, 0.45, 6, 1)],
  ["pencil-6b", pencil("Pencil 6B", 1, 0.4, 8, 1.2)],
  ["fineliner", { name: "Fineliner", spacing: 0.08, size: { min: 0.3, max: 6, default: 1.5 } }],
  ["ballpoint", {
    name: "Ballpoint", spacing: 0.08, opacity: 0.9,
    grain: { strength: 0.15, mode: "moving", scale: 2 },
    dynamics: { size: byPressure(0.7) },
    stabilizer: { streamline: 0.2, lag: 0 },
    size: { min: 0.3, max: 6, default: 1.5 },
  }],
  ["fountain", {
    name: "Fountain", spacing: 0.12,
    tip: { roundness: 0.25 }, angle: { mode: "fixed", deg: 40 },
    dynamics: { size: byPressure(0.3) },
    taper: { in: 3, out: 6 },
    stabilizer: { streamline: 0.3, lag: 0 },
    size: { min: 1, max: 20, default: 4 },
  }],
  ["marker", { name: "Marker", spacing: 0.08, opacity: 0.5, blend: "multiply", size: { min: 2, max: 40, default: 8 } }],
  ["highlighter", {
    name: "Highlighter", spacing: 0.12,
    tip: { roundness: 0.3, hardness: 0.95 }, angle: { mode: "fixed", deg: 80 }, // chisel upright: wide across a line of text
    opacity: 0.45, blend: "multiply",
    stabilizer: { streamline: 0.5, lag: 0 },
    size: { min: 4, max: 60, default: 14 },
  }],
  ["airbrush", {
    name: "Airbrush", spacing: 0.05, tip: { hardness: 0 }, buildup: true, flow: 0.08,
    dynamics: { flow: byPressure(0) },
    size: { min: 4, max: 200, default: 30 },
  }],
  ["watercolour", {
    name: "Watercolour", spacing: 0.08, tip: { hardness: 0.3 }, buildup: true, flow: 0.15,
    jitter: { hue: 0.02 }, blend: "multiply", opacity: 0.9,
    dynamics: { size: byPressure(0.5) },
    size: { min: 4, max: 120, default: 20 },
  }],
  ["chalk", {
    name: "Chalk", spacing: 0.15, scatter: 0.1, tip: { hardness: 0.8 },
    jitter: { size: 0.2, opacity: 0.3, angle: 1 },
    grain: { strength: 0.8, mode: "stamped", scale: 2 },
    dynamics: { size: byPressure(0.6), opacity: { ...tilt, min: 0.5 } },
    size: { min: 2, max: 40, default: 6 },
  }],
  ["eraser-stroke", { name: "Stroke eraser", eraser: "stroke", size: { min: 2, max: 80, default: 10 } }],
  ["eraser", { name: "Eraser", eraser: "partial", size: { min: 2, max: 80, default: 10 } }],
];

/**
 * Covers what's under it in black; "Flatten & redact" burns it into the page image. A tool of
 * its own (not in the brush set), so it can't be edited into something that doesn't cover.
 */
export const REDACTION_MARKER = normalize({ v: 1, name: "Redaction marker", spacing: 0.05, tip: { hardness: 1 }, redact: true, size: { min: 4, max: 120, default: 18 } })!;

registerBrushSet({
  id: DEFAULT_SET_ID,
  name: "Strata",
  brushes: DEFAULTS.map(([slug, o]) => ({ id: `strata.${slug}`, def: normalize({ v: 1, ...o })! })),
});
