/** Distance off the slider (px) at which dragging runs at half speed. */
const HALF_AT = 60;
/** Pressing this close to the thumb grabs it where it is instead of jumping. */
const GRAB = 14;

/**
 * New slider value after the pointer moves `delta` px along a `len` px track while `off` px away
 * from it. On the track the thumb follows the pointer; further away it moves more slowly, for fine control.
 */
export function scrub(value: number, delta: number, off: number, len: number, min: number, max: number): number {
  const k = 1 / (1 + off / HALF_AT);
  return Math.min(max, Math.max(min, value + ((delta * k) / Math.max(1, len)) * (max - min)));
}

/** `v` snapped to `min + k × step`, as a string with no float noise (like the browser's own value). */
export function snapValue(v: number, min: number, step: number): string {
  const places = Math.max(...[step, min].map((n) => (String(n).split(".")[1] ?? "").length));
  return String(Number((min + Math.round((v - min) / step) * step).toFixed(places)));
}

/**
 * Svelte action for `<input type="range">`: the drag keeps going when the pointer leaves the slider,
 * and slows down the further away it goes. Keyboard use is unchanged. Fires `input` like a native drag.
 */
export function precise(input: HTMLInputElement) {
  let id: number | null = null;
  let last = 0;
  let value = 0;
  input.style.touchAction = "none";

  const geom = (e: PointerEvent) => {
    const r = input.getBoundingClientRect();
    const vertical = getComputedStyle(input).writingMode.startsWith("vertical");
    // Vertical sliders here run bottom (min) to top (max).
    const main = vertical ? -e.clientY : e.clientX;
    const start = vertical ? -r.bottom : r.left;
    const len = vertical ? r.height : r.width;
    const cross = vertical ? e.clientX : e.clientY;
    const [lo, hi] = vertical ? [r.left, r.right] : [r.top, r.bottom];
    return { main, start, len, off: Math.max(0, lo - cross, cross - hi) };
  };
  const range = () => [Number(input.min || 0), Number(input.max || 100)] as const;

  function set(v: number) {
    const [min] = range();
    const snapped = snapValue(v, min, Number(input.step) || 1);
    if (snapped === input.value) return;
    input.value = snapped;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function down(e: PointerEvent) {
    if (e.button !== 0 || input.disabled) return;
    e.preventDefault(); // no native jump-and-drag; we drive it
    input.focus();
    input.setPointerCapture(e.pointerId);
    id = e.pointerId;
    const [min, max] = range();
    const g = geom(e);
    value = Number(input.value);
    const at = min + ((g.main - g.start) / g.len) * (max - min);
    const thumb = g.start + ((value - min) / (max - min)) * g.len;
    if (Math.abs(g.main - thumb) > GRAB) {
      value = Math.min(max, Math.max(min, at));
      set(value);
    }
    last = g.main;
  }
  function move(e: PointerEvent) {
    if (e.pointerId !== id) return;
    if (e.buttons === 0) return end(); // released somewhere we never heard about
    const g = geom(e);
    const [min, max] = range();
    value = scrub(value, g.main - last, g.off, g.len, min, max);
    last = g.main;
    set(value);
  }
  function up(e: PointerEvent) {
    if (e.pointerId === id) end();
  }
  function end() {
    id = null;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  input.addEventListener("pointerdown", down);
  input.addEventListener("pointermove", move);
  input.addEventListener("pointerup", up);
  input.addEventListener("pointercancel", up);
  input.addEventListener("lostpointercapture", up); // capture taken away: stop scrubbing
  return {
    destroy() {
      input.removeEventListener("pointerdown", down);
      input.removeEventListener("pointermove", move);
      input.removeEventListener("pointerup", up);
      input.removeEventListener("pointercancel", up);
      input.removeEventListener("lostpointercapture", up);
    },
  };
}
