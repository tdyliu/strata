<script lang="ts">
  import type { InkEngine } from "$lib/ink/engine";
  import type { View } from "$lib/ink/camera";
  import type { ImageItem } from "$lib/doc/items";
  import { editorTransform } from "$lib/items/editing";
  import type { Edges } from "$lib/items/crop";

  let { engine, page, item, view }: { engine: InkEngine; page: number; item: ImageItem; view: View } = $props();

  const zero: Edges = { l: 0, t: 0, r: 0, b: 0 };
  let pending = $state<Edges>({ ...zero });
  let drag: { side: keyof Edges; id: number; x: number; y: number } | null = null;

  const origin = $derived(engine.pageOrigin(page) ?? ([0, 0] as [number, number]));
  const transform = $derived(editorTransform(item, origin, view));
  const m = $derived(transform.slice(7, -1).split(",").map(Number));
  // svelte-ignore state_referenced_locally
  const offset = engine.canvas.getBoundingClientRect();
  const k = $derived(1 / view.scale);
  /** Screen point above the box, for Done / Reset. */
  const barAt = $derived.by(() => {
    const at = (u: number, v: number) => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];
    const pts = [at(0, 0), at(item.w, 0), at(0, item.h), at(item.w, item.h)];
    const x = pts.reduce((a, p) => a + p[0], 0) / 4 + offset.left;
    const top = Math.min(...pts.map((p) => p[1])) + offset.top - 60;
    return { x: Math.min(innerWidth - 110, Math.max(110, x)), y: top > 56 ? top : Math.max(...pts.map((p) => p[1])) + offset.top + 16 };
  });

  function down(side: keyof Edges, e: PointerEvent) {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag = { side, id: e.pointerId, x: e.clientX, y: e.clientY };
  }
  function move(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    // Screen delta into the image's own (rotated, scaled) frame.
    const det = m[0] * m[3] - m[1] * m[2];
    const sx = e.clientX - drag.x, sy = e.clientY - drag.y;
    const lx = (m[3] * sx - m[2] * sy) / det, ly = (-m[1] * sx + m[0] * sy) / det;
    const inward = { l: lx, r: -lx, t: ly, b: -ly }[drag.side];
    pending = { ...zero, [drag.side]: inward };
  }
  function up(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    if (Object.values(pending).some((v) => Math.abs(v) > 0.5)) engine.crop($state.snapshot(pending));
    pending = { ...zero };
  }
</script>

<div class="crop" style:left="{offset.left}px" style:top="{offset.top}px" style:transform style:width="{item.w}px" style:height="{item.h}px" style:--k={k}>
  <div class="frame" style:left="{pending.l}px" style:top="{pending.t}px" style:right="{pending.r}px" style:bottom="{pending.b}px">
    {#each ["l", "t", "r", "b"] as const as side (side)}
      <button
        class="edge {side}"
        aria-label={{ l: "Crop left edge", t: "Crop top edge", r: "Crop right edge", b: "Crop bottom edge" }[side]}
        onpointerdown={(e) => down(side, e)}
        onpointermove={move}
        onpointerup={up}
        onpointercancel={up}
      ><span></span></button>
    {/each}
  </div>
</div>

<div class="bar" role="toolbar" aria-label="Crop" style:left="{barAt.x}px" style:top="{barAt.y}px">
  <button disabled={!item.crop} onclick={() => engine.resetCrop()}>Reset</button>
  <button class="done" onclick={() => engine.endCrop()}>Done</button>
</div>

<style>
  .crop {
    position: fixed;
    transform-origin: 0 0;
    z-index: 30;
    pointer-events: none;
  }
  .frame {
    position: absolute;
    outline: calc(1.5px * var(--k)) solid var(--strata);
    box-shadow: 0 0 0 100vmax rgb(var(--shade-rgb) / 0.28);
  }
  .edge {
    position: absolute;
    pointer-events: auto;
    border: 0;
    padding: 0;
    background: transparent;
    display: grid;
    place-items: center;
    touch-action: none;
  }
  .edge span {
    background: white;
    border: calc(2px * var(--k)) solid var(--strata);
    border-radius: calc(4px * var(--k));
  }
  .l,
  .r {
    top: 0;
    bottom: 0;
    width: calc(44px * var(--k));
    cursor: ew-resize;
  }
  .l {
    left: calc(-22px * var(--k));
  }
  .r {
    right: calc(-22px * var(--k));
  }
  .l span,
  .r span {
    width: calc(8px * var(--k));
    height: min(calc(40px * var(--k)), 60%);
  }
  .t,
  .b {
    left: 0;
    right: 0;
    height: calc(44px * var(--k));
    cursor: ns-resize;
  }
  .t {
    top: calc(-22px * var(--k));
  }
  .b {
    bottom: calc(-22px * var(--k));
  }
  .t span,
  .b span {
    height: calc(8px * var(--k));
    width: min(calc(40px * var(--k)), 60%);
  }
  .edge:focus-visible span {
    outline: calc(2px * var(--k)) solid var(--strata);
  }
  .bar {
    position: fixed;
    z-index: 31;
    transform: translateX(-50%);
    display: flex;
    gap: 4px;
    padding: 4px;
    border-radius: 22px;
    background: var(--film);
    backdrop-filter: blur(12px);
    box-shadow: 0 6px 24px rgb(var(--shade-rgb) / 0.12);
  }
  .bar button {
    font: inherit;
    color: inherit;
    border: 0;
    background: transparent;
    height: 36px;
    padding: 0 14px;
    border-radius: 18px;
    cursor: pointer;
  }
  .bar button:disabled {
    opacity: 0.4;
    cursor: default;
  }
  .bar .done {
    background: var(--strata);
    color: white;
  }
  .bar button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 1px;
  }
  @media (pointer: coarse) {
    .bar button {
      height: 44px;
    }
  }
</style>
