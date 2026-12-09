import { isPressureSpec, type PressureSpec } from "../ink/pressure";

export type Input = "none" | "pressure" | "tilt" | "velocity";
/** Output = lerp(min, 1, curve(input)). */
export interface Dyn {
  input: Input;
  curve: PressureSpec;
  min: number;
}

export interface BrushDef {
  v: 1;
  name: string;
  /** image = asset sha-256 (hex) or null for the procedural round tip. */
  tip: { image: string | null; hardness: number; roundness: number };
  angle: { mode: "fixed" | "follow" | "tilt"; deg: number };
  /** Fraction of diameter. */
  spacing: number;
  /** Fraction of diameter. */
  scatter: number;
  /** Each 0..1; hue in turns, angle in half-turns. */
  jitter: { size: number; opacity: number; hue: number; angle: number };
  /** image null = procedural noise. */
  grain: { image: string | null; strength: number; scale: number; mode: "moving" | "stamped" };
  dynamics: { size: Dyn; opacity: Dyn; flow: Dyn; hue: Dyn };
  /** Extra radius at full tilt, as a fraction of radius. */
  tiltWiden: number;
  /** streamline 0..1, lag in world units. */
  stabilizer: { streamline: number; lag: number };
  /** World-unit lengths. */
  taper: { in: number; out: number };
  /** UI limits, world units. */
  size: { min: number; max: number; default: number };
  opacity: number;
  flow: number;
  /** OVER accumulation within the stroke instead of MAX. */
  buildup: boolean;
  blend: "normal" | "multiply";
  eraser: null | "stroke" | "partial";
  /** Redaction marker: always black, opaque; its marks are burned in by "Flatten & redact". */
  redact: boolean;
}

export const MAX_STAMPS_PER_STROKE = 200_000;

type O = Record<string, unknown>;
const obj = (v: unknown): O => (v && typeof v === "object" && !Array.isArray(v) ? (v as O) : {});
const num = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
const pick = <T>(v: unknown, opts: readonly T[], d: T): T => (opts.includes(v as T) ? (v as T) : d);
const sha = (v: unknown) => (typeof v === "string" && /^[0-9a-f]{64}$/.test(v) ? v : null);
const LINEAR: PressureSpec = { kind: "exp", k: 0 };

/** A copy with only the spec's own fields, so junk never reaches a snapshot or its hash. */
const cleanCurve = (c: PressureSpec): PressureSpec =>
  c.kind === "exp" ? { kind: "exp", k: c.k } : { kind: "points", points: c.points.map(([x, y]) => [x, y] as [number, number]) };

function dyn(raw: unknown): Dyn {
  const r = obj(raw);
  return {
    input: pick(r.input, ["none", "pressure", "tilt", "velocity"] as const, "none"),
    curve: isPressureSpec(r.curve) ? cleanCurve(r.curve) : LINEAR,
    min: num(r.min, 0, 1, 0),
  };
}

/** Clamps every field, fills defaults and drops unknown keys. Null if not a v1 brush object. */
export function normalize(raw: unknown): BrushDef | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || (raw as O).v !== 1) return null;
  const r = raw as O;
  const tip = obj(r.tip), angle = obj(r.angle), jit = obj(r.jitter), grain = obj(r.grain);
  const dy = obj(r.dynamics), stab = obj(r.stabilizer), taper = obj(r.taper), size = obj(r.size);
  const min = num(size.min, 0.1, 500, 0.5);
  const max = num(size.max, min, 1000, Math.max(min, 40));
  return {
    v: 1,
    name: typeof r.name === "string" ? r.name.slice(0, 80) : "Brush",
    tip: { image: sha(tip.image), hardness: num(tip.hardness, 0, 1, 1), roundness: num(tip.roundness, 0.05, 1, 1) },
    angle: { mode: pick(angle.mode, ["fixed", "follow", "tilt"] as const, "fixed"), deg: num(angle.deg, -360, 360, 0) },
    spacing: num(r.spacing, 0.02, 4, 0.1),
    scatter: num(r.scatter, 0, 4, 0),
    jitter: {
      size: num(jit.size, 0, 1, 0),
      opacity: num(jit.opacity, 0, 1, 0),
      hue: num(jit.hue, 0, 1, 0),
      angle: num(jit.angle, 0, 1, 0),
    },
    grain: {
      image: sha(grain.image),
      strength: num(grain.strength, 0, 1, 0),
      scale: num(grain.scale, 0.05, 20, 1),
      mode: pick(grain.mode, ["moving", "stamped"] as const, "moving"),
    },
    dynamics: { size: dyn(dy.size), opacity: dyn(dy.opacity), flow: dyn(dy.flow), hue: dyn(dy.hue) },
    tiltWiden: num(r.tiltWiden, 0, 2, 0),
    stabilizer: { streamline: num(stab.streamline, 0, 1, 0), lag: num(stab.lag, 0, 50, 0) },
    taper: { in: num(taper.in, 0, 200, 0), out: num(taper.out, 0, 200, 0) },
    size: { min, max, default: num(size.default, min, max, Math.min(max, Math.max(min, 4))) },
    opacity: num(r.opacity, 0, 1, 1),
    flow: num(r.flow, 0, 1, 1),
    buildup: r.buildup === true,
    blend: pick(r.blend, ["normal", "multiply"] as const, "normal"),
    eraser: pick(r.eraser, [null, "stroke", "partial"] as const, null),
    redact: r.redact === true,
  };
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as O;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/**
 * 64-bit content hash (two mixed 32-bit lanes, cyrb53-style) of the def's canonical JSON, as 16 hex chars.
 * Synchronous so a stroke can name its brush inside a pointer handler. Not cryptographic:
 * it only dedupes snapshots inside one note.
 */
export function brushHash(def: BrushDef): string {
  // `redact` joins the hash only when set, so brushes from before it keep their keys.
  const { redact, ...rest } = def;
  const s = canonical(redact ? def : rest);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h1 >>> 0).toString(16).padStart(8, "0") + (h2 >>> 0).toString(16).padStart(8, "0");
}
