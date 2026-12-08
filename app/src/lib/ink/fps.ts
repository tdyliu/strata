/**
 * Frame rate cap for panning, zooming and other animation. Pen ink is never capped:
 * it presents straight from the input event.
 */

/** True if a frame at `now` should draw, given the last drawn frame and a cap (0 = none). */
export function frameDue(now: number, last: number, cap: number): boolean {
  if (cap <= 0) return true;
  const period = 1000 / cap;
  return now - last >= period * 0.8; // slack absorbs vsync jitter without letting an extra frame in
}

const RATES = [30, 48, 50, 60, 75, 90, 100, 120, 144, 165, 240];

/** The common refresh rate nearest a measured frame interval (ms). */
export function snapRate(ms: number): number {
  const hz = 1000 / ms;
  return RATES.reduce((a, b) => (Math.abs(b - hz) < Math.abs(a - hz) ? b : a));
}

/** The display's refresh rate, from the median of a few animation frames. */
export function measureRefresh(frames = 20): Promise<number> {
  return new Promise((done) => {
    const d: number[] = [];
    let last = 0;
    const step = (t: number) => {
      if (last) d.push(t - last);
      last = t;
      if (d.length < frames) requestAnimationFrame(step);
      else done(snapRate(d.sort((a, b) => a - b)[d.length >> 1]));
    };
    requestAnimationFrame(step);
  });
}
