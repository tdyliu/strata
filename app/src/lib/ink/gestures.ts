/** What a run of finger touches turned out to be. */
export type GestureEvent =
  | { kind: "tap"; fingers: 2 | 3 }
  | { kind: "scrub-start" }
  | { kind: "scrub"; steps: number }
  | { kind: "scrub-end" }
  | { kind: "hold"; x: number; y: number }
  | { kind: "pinch-start" }
  | { kind: "cancel" };

/** All fingers of a tap land within this of the first. */
export const TAP_LAND_MS = 150;
/** ...and lift within this of the first landing. */
export const TAP_MS = 250;
export const TAP_SLOP = 10;
/** Travel before fingers move the page: a palm settling on the glass rolls less than this. */
export const NAV_SLOP = 16;
export const SCRUB_MS = 500;
/** Horizontal travel per undo or redo step while scrubbing. */
export const SCRUB_STEP = 32;
export const HOLD_MS = 450;
export const HOLD_SLOP = 10;
/** A contact wider or taller than this (CSS px) is a palm. */
export const PALM = 40;
/** A contact that landed small and then grew past this is a palm too. Higher: a flat thumb reaches 45 or so. */
export const PALM_GROWN = 56;
/** ...and this many times the smallest contact seen: some touchscreens report one size for everything, fingertips included. */
export const PALM_RATIO = 1.5;
/** Touches landing this soon after the pen was last seen (drawing, hovering or leaving) are the writing hand.
 *  The default; the person sets it in Settings > Input, from 0 to `PEN_GRACE_MAX`. */
export const PEN_GRACE_MS = 250;
export const PEN_GRACE_MAX = 1000;

interface Touch {
  x0: number;
  y0: number;
  x: number;
  y: number;
  moved: number;
  palm: boolean;
}

/**
 * Classifies finger touches into taps, an undo scrub, a hold, or a pinch. Pure: the caller feeds
 * it pointer data with timestamps and calls `tick` from a timer, so it is testable without a DOM.
 */
export class TouchTracker {
  private touches = new Map<number, Touch>();
  private t0 = 0;
  private fingers = 0;
  private tapOk = false;
  private state: "none" | "pinch" | "scrub" | "hold" | "cancel" = "none";
  private scrubX = 0;
  private scrubbed = 0;
  private penAt = -Infinity;
  /** How long fingers are ignored after the pen was last seen. */
  graceMs = PEN_GRACE_MS;
  private smallest = Infinity;

  constructor(private emit: (e: GestureEvent) => void) {}

  /** The pen drew, hovered or left at `t`. A pen in hover range sends a stream of moves, so one window
   *  covers all three, and a leave that never arrives (common on Windows and Android) costs no more. */
  pen(t: number) {
    this.penAt = t;
  }

  penNear(t: number): boolean {
    return t - this.penAt < this.graceMs;
  }

  isPalm(id: number): boolean {
    return this.touches.get(id)?.palm ?? false;
  }

  /** Fingers down that aren't palms. */
  get count(): number {
    let n = 0;
    for (const t of this.touches.values()) if (!t.palm) n++;
    return n;
  }

  down(id: number, x: number, y: number, t: number, w = 0, h = 0) {
    const palm = this.palmSized(w, h, PALM) || this.penNear(t);
    if (palm) {
      this.touches.set(id, { x0: x, y0: y, x, y, moved: 0, palm });
      this.cancel();
      return;
    }
    if (this.count === 0) {
      this.t0 = t;
      this.fingers = 0;
      this.tapOk = !this.hasPalm();
      this.state = "none";
    } else if (t - this.t0 > TAP_LAND_MS) this.tapOk = false;
    this.touches.set(id, { x0: x, y0: y, x, y, moved: 0, palm });
    this.fingers = Math.max(this.fingers, this.count);
  }

  move(id: number, x: number, y: number, _t: number, w = 0, h = 0) {
    const f = this.touches.get(id);
    if (!f || f.palm) return;
    if (this.palmSized(w, h, PALM_GROWN)) {
      this.cancel();
      f.palm = true;
      return;
    }
    f.x = x;
    f.y = y;
    f.moved = Math.max(f.moved, Math.hypot(x - f.x0, y - f.y0));
    if (f.moved >= TAP_SLOP) this.tapOk = false;
    if (this.state === "none" && this.count >= 2 && f.moved >= NAV_SLOP) {
      this.state = "pinch";
      this.emit({ kind: "pinch-start" });
    } else if (this.state === "scrub") {
      const steps = Math.trunc((this.meanX() - this.scrubX) / SCRUB_STEP);
      if (steps !== this.scrubbed) {
        this.emit({ kind: "scrub", steps: steps - this.scrubbed });
        this.scrubbed = steps;
      }
    }
  }

  up(id: number, t: number) {
    const f = this.touches.get(id);
    if (!f) return;
    this.touches.delete(id);
    if (f.palm) return;
    if (t - this.t0 > TAP_MS) this.tapOk = false;
    if (this.state === "scrub" && this.count < 2) {
      this.state = "cancel"; // finished: nothing more from this run
      this.emit({ kind: "scrub-end" });
    }
    if (this.count === 0) {
      if (this.state === "none" && this.tapOk && (this.fingers === 2 || this.fingers === 3))
        this.emit({ kind: "tap", fingers: this.fingers });
      this.state = "none";
      this.fingers = 0;
    }
  }

  /** Call every ~50 ms while fingers are down: holds fire from here. */
  tick(t: number) {
    if (this.state !== "none") return;
    const fs = [...this.touches.values()].filter((f) => !f.palm);
    if (fs.length === 2 && this.fingers === 2 && t - this.t0 >= SCRUB_MS && fs.every((f) => f.moved < TAP_SLOP)) {
      this.state = "scrub";
      this.scrubX = this.meanX();
      this.scrubbed = 0;
      this.tapOk = false;
      this.emit({ kind: "scrub-start" });
    } else if (fs.length === 1 && this.fingers === 1 && t - this.t0 >= HOLD_MS && fs[0].moved < HOLD_SLOP) {
      this.state = "hold";
      this.emit({ kind: "hold", x: fs[0].x, y: fs[0].y });
    }
  }

  get pinching(): boolean {
    return this.state === "pinch";
  }

  /** The touches down were a palm (a pen came, or the system took them back): what they were doing ends. */
  rejectAll() {
    this.cancel();
    for (const f of this.touches.values()) f.palm = true;
  }

  /** Forget everything (e.g. a pointercancel storm, or the canvas lost focus). */
  reset() {
    this.touches.clear();
    this.state = "none";
    this.fingers = 0;
  }

  private cancel() {
    this.tapOk = false;
    if (this.count === 0 || this.state === "cancel") return;
    if (this.state === "scrub") this.emit({ kind: "scrub-end" });
    this.state = "cancel";
    this.emit({ kind: "cancel" });
  }

  private palmSized(w: number, h: number, limit: number): boolean {
    const size = Math.max(w, h);
    if (size > 0) this.smallest = Math.min(this.smallest, size);
    return size > limit && size > this.smallest * PALM_RATIO;
  }

  private hasPalm(): boolean {
    for (const t of this.touches.values()) if (t.palm) return true;
    return false;
  }

  private meanX(): number {
    let s = 0;
    let n = 0;
    for (const t of this.touches.values())
      if (!t.palm) {
        s += t.x;
        n++;
      }
    return n ? s / n : 0;
  }
}
