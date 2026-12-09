<script lang="ts">
  import { toScreen } from "$lib/ink/camera";
  import { GAP } from "$lib/doc/paper";
  import type { EngineState, InkEngine } from "$lib/ink/engine";

  let { engine, s }: { engine: InkEngine; s: EngineState } = $props();

  /** A "+" in each gap below a page (and below the last), placed on screen; hidden while drawing. */
  const spots = $derived.by(() => {
    void s.pages; // re-place after pages are added, removed or resized
    if (s.drawing || s.setup.paper === "infinite" || s.setup.paper === "endless") return [];
    // Not when zoomed out so far that the gaps are slivers.
    if (GAP * s.view.scale < 6) return [];
    const r = engine.canvas.getBoundingClientRect();
    return engine.pages.flatMap((pg, i) => {
      const [x, y] = toScreen(s.view, pg.rect.x + pg.rect.w / 2, pg.rect.y + pg.rect.h + GAP / 2);
      const on = x > -40 && y > -40 && x < r.width + 40 && y < r.height + 40;
      return on ? [{ at: i + 1, x: x + r.left, y: y + r.top }] : [];
    });
  });

  function add(at: number) {
    engine.doc.addPage(at);
  }
</script>

{#each spots as p (p.at)}
  <button class="gap" style:left="{p.x}px" style:top="{p.y}px" aria-label="Add a page after page {p.at}" title="Add page" onclick={() => add(p.at)}>
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
  </button>
{/each}

<style>
  .gap {
    position: fixed;
    z-index: 2;
    width: 44px;
    height: 44px;
    margin: -22px 0 0 -22px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--slate);
    cursor: pointer;
    opacity: 0.55;
    transition: opacity 120ms ease;
  }
  .gap::before {
    content: "";
    position: absolute;
    inset: 10px;
    border: 1px solid var(--rule);
    border-radius: 50%;
    background: var(--paper);
  }
  .gap svg {
    position: relative;
    fill: none;
    stroke: currentColor;
    stroke-width: 2;
    stroke-linecap: round;
  }
  .gap:hover,
  .gap:focus-visible {
    opacity: 1;
    color: var(--strata);
  }
  .gap:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: -4px;
  }
</style>
