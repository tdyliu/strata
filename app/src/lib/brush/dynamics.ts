import { compile } from "../ink/pressure";
import type { Dyn } from "./def";

/** tilt 0..1 (|tilt| / 70°), vel 0..1 (world units per ms ÷ 2, clamped). */
export interface Sample {
  p: number;
  tilt: number;
  vel: number;
}
export type DynFn = (s: Sample) => number;

/** "pressure" runs through the user's pressure curve first, then the brush's own curve. */
export function compileDyn(d: Dyn, userPressure: (p: number) => number): DynFn {
  if (d.input === "none") return () => 1;
  const curve = compile(d.curve);
  const read: (s: Sample) => number =
    d.input === "pressure" ? (s) => userPressure(s.p) : d.input === "tilt" ? (s) => s.tilt : (s) => s.vel;
  return (s) => d.min + (1 - d.min) * curve(Math.min(1, Math.max(0, read(s))));
}
