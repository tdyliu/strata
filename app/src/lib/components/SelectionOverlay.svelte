<script lang="ts">
  import { fit } from "./fit";
  import type { BrushDef } from "$lib/brush/def";
  import type { EngineState, InkEngine } from "$lib/ink/engine";
  import { handlePoints } from "$lib/ink/select";
  import { canEditText } from "$lib/items/transform";

  let { engine, s, color, brush, ontoimage }: { engine: InkEngine; s: EngineState; color: string; brush: BrushDef | null; ontoimage?: () => void } = $props();

  let layerMenu = $state(false);
  const editText = $derived.by(() => {
    const sel = s.selection;
    return !!sel && canEditText(sel.ids, s.selectedItems);
  });

  const lassoPath = $derived(s.lasso ? s.lasso.map(([x, y]) => `${x},${y}`).join(" ") : "");
  const frame = $derived.by(() => {
    const sel = s.selection;
    const off = sel && engine.pageOrigin(sel.page);
    return sel && off ? handlePoints(sel.box, sel.xf, s.view, off) : null;
  });
  const bar = $derived.by(() => {
    if (!frame) return null;
    const xs = frame.corners.map((c) => c[0]);
    const ys = [...frame.corners.map((c) => c[1]), frame.rotate[1]];
    const x = Math.min(innerWidth - 170, Math.max(170, (Math.min(...xs) + Math.max(...xs)) / 2));
    const top = Math.min(...ys) - 64;
    // No room above: put it under the box.
    return { x, y: top > 60 ? top : Math.min(innerHeight - 60, Math.max(...ys) + 16) };
  });
</script>

{#if s.lasso || frame}
  <svg class="overlay" class:drawing={s.drawing} aria-hidden="true">
    {#if s.lasso}
      {#each s.lassoHits ?? [] as line, i (i)}
        <polyline class="held" points={line.map(([x, y]) => `${x},${y}`).join(" ")} />
      {/each}
      <polyline class="lasso" points={lassoPath} />
    {/if}
    {#if frame}
      <polygon class="box" points={frame.corners.map((c) => c.join(",")).join(" ")} />
      <line class="stem" x1={(frame.corners[0][0] + frame.corners[1][0]) / 2} y1={(frame.corners[0][1] + frame.corners[1][1]) / 2} x2={frame.rotate[0]} y2={frame.rotate[1]} />
      {#each frame.corners as [x, y], i (i)}
        <rect class="corner" x={x - 6} y={y - 6} width="12" height="12" rx="3" />
      {/each}
      <circle class="rotate" cx={frame.rotate[0]} cy={frame.rotate[1]} r="7" />
    {/if}
  </svg>
{/if}

{#if s.selection && bar}
  <div class="bar" role="toolbar" aria-label="Selection" style:left="{bar.x}px" style:top="{bar.y}px">
    <button title="Use the current colour" aria-label="Recolour" onclick={() => engine.selectionAction({ kind: "color", color })}>
      <span class="swatch" style:--ink={color}></span>
    </button>
    {#if s.selection.ids.length === 0 && s.selectedItems.length === 1 && s.selectedItems[0].kind === "image"}
      <button title="Crop" aria-label="Crop" onclick={() => engine.selectionAction({ kind: "crop" })}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M7 3v14h14M3 7h14v14" /></svg>
      </button>
    {/if}
    {#if editText}
      <button title="Edit text" aria-label="Edit text" onclick={() => engine.selectionAction({ kind: "editText" })}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 7V5h11v2M10.5 5v14M8 19h5M15 19l5-5-2-2-5 5v2z" /></svg>
      </button>
    {/if}
    <button title="Use the current brush" aria-label="Change brush" disabled={!brush || !s.selection.ids.length} onclick={() => brush && engine.selectionAction({ kind: "brush", def: $state.snapshot(brush) })}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 20c3 0 5-2 5-4.5S11 12 14 12M14 12l6-8M14 12l2 2" /></svg>
    </button>
    {#if ontoimage && s.selection.ids.length && !s.selection.items.length}
      <button title="Convert to image" aria-label="Convert to image" onclick={ontoimage}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 8.5h.01" /></svg>
      </button>
    {/if}
    <button title="Duplicate (Ctrl+D)" aria-label="Duplicate" onclick={() => engine.selectionAction({ kind: "duplicate" })}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 8h11v11H8zM5 16V5h11" /></svg>
    </button>
    {#if s.layers.length > 1}
      <div class="menu-wrap">
        <button title="Move to layer" aria-label="Move to layer" aria-expanded={layerMenu} onclick={() => (layerMenu = !layerMenu)}>
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="m12 4 8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4" /></svg>
        </button>
        {#if layerMenu}
          <div class="menu" role="menu" use:fit>
            {#each [...s.layers].reverse() as l (l.id)}
              <button role="menuitem" disabled={l.locked} onclick={() => ((layerMenu = false), engine.selectionAction({ kind: "layer", layer: l.id }))}>{l.name}</button>
            {/each}
          </div>
        {/if}
      </div>
    {/if}
    <button class="danger" title="Delete (Delete)" aria-label="Delete" onclick={() => engine.selectionAction({ kind: "delete" })}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></svg>
    </button>
    <button title="Done (Escape)" aria-label="Deselect" onclick={() => engine.select(null)}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="m5 12 5 5 9-10" /></svg>
    </button>
  </div>
{/if}

<style>
  .overlay {
    position: fixed;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }
  .lasso,
  .box,
  .stem {
    fill: none;
    stroke: var(--strata);
    stroke-width: 1.5;
    stroke-dasharray: 6 5;
  }
  .lasso {
    stroke-linejoin: round;
  }
  /* What the loop holds so far: a soft marker over each stroke and object. */
  .held {
    fill: none;
    stroke: rgb(var(--strata-rgb) / 0.35);
    stroke-width: 8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .box {
    fill: rgb(var(--strata-rgb) / 0.04);
  }
  .stem {
    stroke-dasharray: none;
  }
  .corner,
  .rotate {
    fill: white;
    stroke: var(--strata);
    stroke-width: 2;
  }
  .bar {
    position: fixed;
    transform: translateX(-50%);
    display: flex;
    gap: 2px;
    padding: 4px;
    border-radius: 22px;
    background: var(--film);
    backdrop-filter: blur(12px);
    box-shadow: 0 6px 24px rgb(var(--shade-rgb) / 0.12);
  }
  .drawing {
    opacity: 0.25;
  }
  button {
    min-width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 12px;
    background: none;
    color: var(--graphite);
    font: inherit;
  }
  button:hover:not(:disabled) {
    background: rgb(var(--shade-rgb) / 0.06);
  }
  button:disabled {
    color: var(--slate);
    opacity: 0.5;
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: -2px;
  }
  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .danger {
    color: var(--danger);
  }
  .swatch {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--ink);
    box-shadow: inset 0 0 0 1px rgb(var(--shade-rgb) / 0.2);
  }
  .menu-wrap {
    position: relative;
  }
  .menu {
    position: absolute;
    top: 52px;
    left: 50%;
    transform: translateX(-50%);
    min-width: 160px;
    padding: 4px;
    border-radius: 12px;
    background: var(--film);
    backdrop-filter: blur(12px);
    box-shadow: 0 6px 24px rgb(var(--shade-rgb) / 0.12);
  }
  .menu button {
    width: 100%;
    justify-content: start;
    padding: 0 12px;
    display: flex;
    align-items: center;
  }
</style>
