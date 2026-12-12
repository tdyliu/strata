/**
 * Frame rate cap for panning, zooming and other animation. Pen ink is never capped:
 * it presents straight from the input event.
 */

/** The display's refresh rate once measured (0 until then); measured on first use. */
let hz = 0;
let measuring = false;
function displayHz(): number {
  if (!measuring && typeof requestAnimationFrame === "function") {
    measuring = true;
    void measureRefresh().then((r) => (hz = r));
  }
  return hz;
}

/** True if a frame at `now` should draw, given the last drawn frame and a cap (0 = none). */
export function frameDue(now: number, last: number, cap: number, refresh = displayHz()): boolean {
  cap = evenCap(cap, refresh);
  if (cap <= 0) return true;
  const period = 1000 / cap;
  return now - last >= period * 0.8; // slack absorbs vsync jitter without letting an extra frame in
}

/**
 * A cap the display can show evenly: its refresh rate divided by a whole number. 90 on a 120 Hz
 * screen would mix 8.3 and 16.7 ms frames (judder), so it becomes 120; 60 stays 60.
 */
export function evenCap(cap: number, hz: number): number {
  if (cap <= 0 || hz <= 0) return cap;
  return hz / Math.max(1, Math.round(hz / cap));
}

/** Battery-saving caps for a display: its rate halved, thirded, quartered, never under 30. */
export function evenCaps(hz: number): number[] {
  return [2, 3, 4].map((k) => Math.round(hz / k)).filter((r) => r >= 30);
}

const RATES =[30, 48, 50, 60, 75, 90, 100, 120, 144, 165, 240];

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
