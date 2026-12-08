/**
 * Pressure response: how raw stylus pressure (0..1) maps to the pressure brushes use.
 * Either a one-knob exponential or a user-drawn curve through interior points;
 * both are pinned at (0, 0) and (1, 1) and always monotonic.
 */
export type Pt = [x: number, y: number];
export type PressureSpec = { kind: "exp"; k: number } | { kind: "points"; points: Pt[] };

/** 0 is linear, positive is softer (full width sooner), negative is firmer. */
export const PRESSURE_K_RANGE = [-4, 4] as const;
export const DEFAULT_PRESSURE: PressureSpec = { kind: "exp", k: 2 };
export const MAX_POINTS = 8;
/** Minimum horizontal distance between points (and from the fixed ends). */
export const MIN_GAP = 0.02;

/** f(x) = (1 - e^(-kx)) / (1 - e^(-k)). At k = 2, half pressure gives 73%. */
export function expCurve(x: number, k: number): number {
  if (Math.abs(k) < 1e-6) return x;
  return Math.expm1(-k * x) / Math.expm1(-k);
}

/** Build a fast evaluator. Input is clamped to 0..1; NaN reads as 0. */
export function compile(spec: PressureSpec): (p: number) => number {
  const f = spec.kind === "exp" ? (x: number) => expCurve(x, spec.k) : monotoneSpline([[0, 0], ...spec.points, [1, 1]]);
  return (p) => (p > 0 ? f(Math.min(p, 1)) : 0);
}

/**
 * Fritsch–Carlson monotone cubic: a smooth curve through every point that never
 * overshoots, so a monotonic set of points gives a monotonic response.
 */
function monotoneSpline(pts: Pt[]): (x: number) => number {
  const n = pts.length;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const d: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  const m: number[] = [d[0]];
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2);
  m.push(d[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) {
      m[i] = m[i + 1] = 0;
      continue;
    }
    const a = m[i] / d[i];
    const b = m[i + 1] / d[i];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * d[i];
      m[i + 1] = t * b * d[i];
    }
  }
  return (x) => {
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    return (
      (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1]
    );
  };
}

// ---- editing (pure; always returns new arrays) ------------------------------

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Neighbours of index i, counting the fixed ends (0,0) and (1,1). */
function bounds(pts: Pt[], i: number) {
  const prev = i > 0 ? pts[i - 1] : ([0, 0] as Pt);
  const next = i < pts.length - 1 ? pts[i + 1] : ([1, 1] as Pt);
  return { x0: prev[0] + MIN_GAP, x1: next[0] - MIN_GAP, y0: prev[1], y1: next[1] };
}

export function addPoint(pts: Pt[], x: number, y: number): Pt[] {
  if (pts.length >= MAX_POINTS) return pts;
  if (x < MIN_GAP || x > 1 - MIN_GAP || pts.some((p) => Math.abs(p[0] - x) < MIN_GAP)) return pts;
  const out = [...pts, [x, y] as Pt].sort((a, b) => a[0] - b[0]);
  const i = out.findIndex((p) => p[0] === x);
  const b = bounds(out, i);
  out[i] = [x, clamp(y, b.y0, b.y1)];
  return out;
}

export function movePoint(pts: Pt[], i: number, x: number, y: number): Pt[] {
  const b = bounds(pts, i);
  const out = pts.slice();
  out[i] = [clamp(x, b.x0, b.x1), clamp(y, b.y0, b.y1)];
  return out;
}

export function removePoint(pts: Pt[], i: number): Pt[] {
  return pts.filter((_, j) => j !== i);
}

/** Points that reproduce an exponential curve, to start editing from the simple setting. */
export function sampleExp(k: number): Pt[] {
  return [1, 2, 3, 4, 5].map((i) => [i / 6, expCurve(i / 6, k)] as Pt);
}

/** Validates untrusted input (localStorage, files). */
export function isPressureSpec(v: unknown): v is PressureSpec {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  if (s.kind === "exp") return typeof s.k === "number" && s.k >= PRESSURE_K_RANGE[0] && s.k <= PRESSURE_K_RANGE[1];
  if (s.kind !== "points" || !Array.isArray(s.points) || s.points.length > MAX_POINTS) return false;
  let px = 0;
  let py = 0;
  for (const p of s.points) {
    if (!Array.isArray(p) || p.length !== 2 || !p.every((n) => typeof n === "number" && n >= 0 && n <= 1)) return false;
    if (p[0] <= px || p[0] >= 1 || p[1] < py) return false;
    px = p[0];
    py = p[1];
  }
  return true;
}

// ---- calibration ------------------------------------------------------------

/** Raw pressure samples per stroke, for each comfortable writing strength. */
export interface CalibrationSamples {
  soft: number[][];
  normal: number[][];
  hard: number[][];
}

/** Output each comfortable strength should produce. */
export const CALIBRATION_TARGETS = { soft: 0.3, normal: 0.6, hard: 0.92 } as const;
/** Samples dropped from each end of a stroke, where pressure ramps on landing and lifting. */
const TRIM = 5;
export const MIN_SAMPLES = 30;

const median = (xs: number[]) => {
  const s = xs.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Fit a curve so the writer's own light, everyday and firm pressures land on
 * 30%, 60% and 92% output.
 */
export function calibrate(s: CalibrationSamples): { points: Pt[] } | { error: string } {
  const levels = (["soft", "normal", "hard"] as const).map((key) => {
    const kept = s[key].flatMap((stroke) => stroke.slice(TRIM, -TRIM)).filter((p) => p > 0);
    return { key, kept };
  });
  const short = levels.find((l) => l.kept.length < MIN_SAMPLES);
  if (short) return { error: `There wasn't enough ${label(short.key)} writing. Write a little more and try again.` };
  const xs = levels.map((l) => clamp(median(l.kept), MIN_GAP * 2, 1 - MIN_GAP * 2));
  if (xs[1] - xs[0] < 0.04 || xs[2] - xs[1] < 0.04)
    return { error: "The three strengths came out too close together. Try pressing more lightly and more firmly." };
  return { points: levels.map((l, i) => [xs[i], CALIBRATION_TARGETS[l.key]] as Pt) };
}

function label(key: keyof CalibrationSamples) {
  return key === "soft" ? "light" : key === "hard" ? "firm" : "everyday";
}
