/** The interface scale (CSS zoom on the `.ui` layer): window pixels divide by it to become CSS lengths there. */
export function uiZoom(): number {
  return (document.querySelector(".ui") as (HTMLElement & { currentCSSZoom?: number }) | null)?.currentCSSZoom ?? 1;
}
