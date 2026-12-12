/** Where each menu or list was last scrolled to, until Strata closes. */
const places = new Map<string, number>();

/** Opens a scrolling element where it was left. A new key is another place (another folder, say). */
export function keepScroll(node: HTMLElement, key: string) {
  let raf = 0;
  const restore = () => {
    const top = places.get(key) ?? 0;
    // After layout, and after `fit` has made a tall menu scroll.
    raf = requestAnimationFrame(() => (raf = requestAnimationFrame(() => ((raf = 0), (node.scrollTop = top)))));
  };
  const save = () => {
    if (!raf) places.set(key, node.scrollTop);
  };
  restore();
  node.addEventListener("scroll", save, { passive: true });
  return {
    update: (next: string) => {
      if (next === key) return;
      cancelAnimationFrame(raf);
      key = next;
      restore();
    },
    destroy: () => {
      cancelAnimationFrame(raf);
      node.removeEventListener("scroll", save);
    },
  };
}
