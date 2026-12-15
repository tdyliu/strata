/**
 * Laser pointer: marks that show where someone is pointing and then fade away. They never become
 * ink, aren't saved and can't be undone. Collaborators see them through the live cursor channel
 * (`LivePoint.laser`).
 */

/** "trail": a comet tail that fades behind the tip. "ink": the whole mark stays while drawing, then
 * fades after the pen lifts (for circling or underlining). "dot": a glowing dot with a short tail. */
export type LaserStyle = "trail" | "ink" | "dot";
export const LASER_STYLES: { id: LaserStyle; label: string }[] = [
  { id: "trail", label: "Trail" },
  { id: "ink", label: "Mark, fades when lifted" },
  { id: "dot", label: "Dot" },
];
/** "neon": the colour glowing around a white core. "solid": the colour alone, like a marker. */
export type LaserLook = "neon" | "solid";
export const LASER_LOOKS: { id: LaserLook; label: string }[] = [
  { id: "neon", label: "Neon" },
  { id: "solid", label: "Solid" },
];
/** Bright enough to read over ink on light and dark paper. */
export const LASER_COLORS = ["#FF3B30", "#34C759", "#0A84FF", "#FF2D92", "#FFB800"];

/** How long a point lasts after it's drawn ("trail", "dot") or after the lift ("ink"), in ms. */
export const LASER_LIFE: Record<LaserStyle, number> = { trail: 700, ink: 1200, dot: 160 };
/** Points closer than this (page px) to the last one are skipped. */
const MIN_STEP = 1.5;
/** At most this many points per mark go over the wire. */
const WIRE_POINTS = 96;

export interface LaserMark {
  page: number;
  style: LaserStyle;
  look: LaserLook;
  color: string;
  /** x, y, time (ms, this device's clock) per point. */
  pts: number[];
  /** When the pen lifted; null while still drawing. */
  liftedAt: number | null;
}

/** A mark as sent to collaborators: times become ages (ms before sending), so clocks needn't agree. */
export interface LaserWire {
  page: number;
  style: LaserStyle;
  /** Missing from v0.11 peers: neon. */
  look?: LaserLook;
  color: string;
  /** x, y, age per point. */
  pts: number[];
  /** Ms since the lift, or -1 while drawing. */
  lifted: number;
}

/** 1 when fresh, 0 when gone: how visible a point (drawn at `t`) of `m` is at `now`. */
export function pointAlpha(m: LaserMark, t: number, now: number): number {
  const life = LASER_LIFE[m.style];
  if (m.style === "ink") return m.liftedAt === null ? 1 : Math.max(0, 1 - (now - m.liftedAt) / life);
  return Math.max(0, 1 - (now - t) / life);
}

/** The mark has nothing left to show. */
export function markGone(m: LaserMark, now: number): boolean {
  if (!m.pts.length) return m.liftedAt !== null;
  const last = m.pts[m.pts.length - 1];
  if (m.style === "ink") return m.liftedAt !== null && now - m.liftedAt >= LASER_LIFE.ink;
  return m.liftedAt !== null && now - last >= LASER_LIFE[m.style];
}

/** Drops points that have fully faded, so a long "trail" doesn't grow without end. */
function prune(m: LaserMark, now: number) {
  if (m.style === "ink") return;
  const life = LASER_LIFE[m.style];
  let i = 0;
  while (i + 3 < m.pts.length && now - m.pts[i + 2] >= life) i += 3;
  if (i) m.pts.splice(0, i);
}

/** This device's laser marks: the one being drawn and any still fading. */
export class Laser {
  style: LaserStyle = "ink";
  look: LaserLook = "neon";
  color = LASER_COLORS[0];
  marks: LaserMark[] = [];

  down(page: number, x: number, y: number, t: number) {
    this.marks.push({ page, style: this.style, look: this.look, color: this.color, pts: [x, y, t], liftedAt: null });
  }

  move(x: number, y: number, t: number) {
    const m = this.current();
    if (!m) return;
    const n = m.pts.length;
    if (Math.hypot(x - m.pts[n - 3], y - m.pts[n - 2]) < MIN_STEP) {
      m.pts[n - 1] = t; // still here: the tip stays fresh
      return;
    }
    m.pts.push(x, y, t);
    prune(m, t);
  }

  up(t: number) {
    const m = this.current();
    if (m) m.liftedAt = t;
  }

  current(): LaserMark | null {
    const m = this.marks[this.marks.length - 1];
    return m && m.liftedAt === null ? m : null;
  }

  /** Forgets faded marks; true while anything is left to draw. */
  tick(now: number): boolean {
    for (const m of this.marks) prune(m, now);
    this.marks = this.marks.filter((m) => !markGone(m, now));
    return this.marks.length > 0;
  }

  /** The newest mark for collaborators, or null when there's nothing to show. */
  wire(now: number): LaserWire | null {
    const m = this.marks[this.marks.length - 1];
    if (!m || markGone(m, now)) return null;
    const step = Math.max(1, Math.ceil(m.pts.length / 3 / WIRE_POINTS));
    const pts: number[] = [];
    const n = m.pts.length / 3;
    for (let i = 0; i < n; i += step) pts.push(round(m.pts[i * 3]), round(m.pts[i * 3 + 1]), Math.round(now - m.pts[i * 3 + 2]));
    // Always end on the tip.
    if ((n - 1) % step) pts.push(round(m.pts[(n - 1) * 3]), round(m.pts[(n - 1) * 3 + 1]), Math.round(now - m.pts[(n - 1) * 3 + 2]));
    return { page: m.page, style: m.style, look: m.look, color: m.color, pts, lifted: m.liftedAt === null ? -1 : Math.round(now - m.liftedAt) };
  }
}

const round = (v: number) => Math.round(v * 10) / 10;

/** A collaborator's mark, rebuilt on this device's clock from when it arrived. */
export function fromWire(w: LaserWire, arrived: number): LaserMark {
  const pts: number[] = [];
  for (let i = 0; i + 2 < w.pts.length; i += 3) pts.push(w.pts[i], w.pts[i + 1], arrived - w.pts[i + 2]);
  return { page: w.page, style: w.style, look: w.look === "solid" ? "solid" : "neon", color: w.color, pts, liftedAt: w.lifted < 0 ? null : arrived - w.lifted };
}
