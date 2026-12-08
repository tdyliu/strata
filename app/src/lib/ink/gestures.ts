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
export const SCRUB_MS = 500;
/** Horizontal travel per undo or redo step while scrubbing. */
export const SCRUB_STEP = 32;
export const HOLD_MS = 450;
export const HOLD_SLOP = 10;
/** A contact wider or taller than this (CSS px) is a palm. */
export const PALM = 40;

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

  constructor(private emit: (e: GestureEvent) => void) {}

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
    const palm = w > PALM || h > PALM;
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

  move(id: number, x: number, y: number, _t: number) {
    const f = this.touches.get(id);
    if (!f || f.palm) return;
    f.x = x;
    f.y = y;
    f.moved = Math.max(f.moved, Math.hypot(x - f.x0, y - f.y0));
    if (f.moved >= TAP_SLOP) this.tapOk = false;
    if (this.state === "none" && this.count >= 2 && f.moved >= TAP_SLOP) {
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

  /** A pen touched down: whatever the fingers were doing yields. */
  penDown() {
    this.cancel();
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
