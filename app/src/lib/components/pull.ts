/** How far the finger has to bring the list down before letting go refreshes it, in px. */
export const PULL = 72;

/** Pull down from the top of a list to refresh it. `onmove` gets the distance shown (0 when let go). */
export function pull(node: HTMLElement, o: { onmove: (px: number) => void; onpull: () => void; busy: () => boolean }) {
  let x = 0, y = 0, by = 0, on = false, watching = false;
  const start = (e: TouchEvent) => {
    watching = e.touches.length === 1 && node.scrollTop <= 0 && !o.busy();
    [x, y] = [e.touches[0].clientX, e.touches[0].clientY];
  };
  const move = (e: TouchEvent) => {
    if (!watching) return;
    const dx = e.touches[0].clientX - x, dy = e.touches[0].clientY - y;
    if (!on) {
      if (Math.hypot(dx, dy) < 8) return;
      // Sideways, upwards, a second finger, or a held note being carried: not a pull.
      if (dy < Math.abs(dx) || e.touches.length > 1 || o.busy()) return void (watching = false);
      on = true;
    }
    if (e.cancelable) e.preventDefault();
    by = Math.max(0, Math.min((dy - 8) / 2, PULL * 1.4));
    o.onmove(by);
  };
  const end = (e: TouchEvent) => {
    if (on && by >= PULL && e.type === "touchend") o.onpull();
    if (on) o.onmove(0);
    on = watching = false;
    by = 0;
  };
  node.addEventListener("touchstart", start, { passive: true });
  node.addEventListener("touchmove", move, { passive: false });
  node.addEventListener("touchend", end);
  node.addEventListener("touchcancel", end);
  return {
    destroy: () => {
      node.removeEventListener("touchstart", start);
      node.removeEventListener("touchmove", move);
      node.removeEventListener("touchend", end);
      node.removeEventListener("touchcancel", end);
    },
  };
}
