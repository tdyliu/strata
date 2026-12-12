/**
 * Keeps a popup on screen: it shifts up or left by what overflows the window (with an 8 px margin,
 * plus the system gesture bar), and scrolls itself if it is taller than the window. Re-fits when
 * its content changes size (a settings tab, say). Use on menus and panels: `<div role="menu" use:fit>`.
 */
export function fit(node: HTMLElement) {
  const M = 8;
  const place = () => {
    // Screen px from getBoundingClientRect; CSS px for styles. Under `zoom` they differ.
    const z = (node as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1;
    const top = node.scrollTop; // lifting the cap to measure scrolls back to the top
    node.style.translate = "";
    node.style.maxHeight = "";
    const r = node.getBoundingClientRect();
    const vw = innerWidth, vh = innerHeight - bottomInset();
    const room = vh - Math.max(r.top, M) - M; // from where it sits (or the top margin) to the bottom
    let h = Math.min(r.height, vh - 2 * M);
    if (r.height > room) {
      // Stay put and shorten when there's fair room below; only a popup low on the screen moves up.
      if (room >= Math.min(h, 0.6 * vh)) h = room;
      node.style.maxHeight = `${h / z}px`;
      node.style.overflowY = "auto";
      node.style.overscrollBehavior = "contain";
    }
    const dy = r.top + h > vh - M ? vh - M - (r.top + h) : r.top < M ? M - r.top : 0;
    const dx = r.right > vw - M ? vw - M - r.right : r.left < M ? M - r.left : 0;
    if (dx || dy) node.style.translate = `${dx / z}px ${dy / z}px`;
    node.scrollTop = top;
  };
  let raf = requestAnimationFrame(place);
  let lastH = -1;
  const ro = new ResizeObserver(() => {
    const h = node.scrollHeight; // content height: ignores the cap this action sets itself
    if (h === lastH) return;
    lastH = h;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(place);
  });
  ro.observe(node);
  for (const c of node.children) ro.observe(c);
  addEventListener("resize", place);
  return {
    destroy: () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      removeEventListener("resize", place);
    },
  };
}

let inset: number | null = null;
/** The gesture bar or home indicator the page is drawn under (edge to edge on Android), in screen px. */
function bottomInset(): number {
  if (inset !== null) return inset;
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;bottom:0;height:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none";
  document.body.append(probe);
  inset = probe.getBoundingClientRect().height;
  probe.remove();
  return inset;
}
