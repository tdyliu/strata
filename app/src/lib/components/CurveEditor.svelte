<script lang="ts">
  import { addPoint, compile, movePoint, removePoint, type Pt } from "$lib/ink/pressure";
  import { curvePath, plotFrame } from "./plot";

  let {
    points,
    live = null,
    onchange,
    title = "Pressure curve",
    axis = "pen pressure",
  }: {
    points: Pt[];
    live?: number | null;
    onchange: (points: Pt[]) => void;
    /** What the curve maps, and what its input is (a brush dynamic can be driven by tilt or speed). */
    title?: string;
    axis?: string;
  } = $props();

  const SIZE = 232;
  const PAD = 14;
  const { toPx, fromPx } = plotFrame(SIZE, PAD);

  let svg: SVGSVGElement;
  let dragging = $state(-1);
  let selected = $state(-1);

  const spec = $derived({ kind: "points" as const, points });
  const liveY = $derived(live === null ? null : compile(spec)(live));
  const pct = (v: number) => Math.round(v * 100);

  function local(e: PointerEvent): [number, number] {
    const r = svg.getBoundingClientRect();
    const [x, y] = fromPx(((e.clientX - r.left) / r.width) * SIZE, ((e.clientY - r.top) / r.height) * SIZE);
    return [x, y];
  }

  function down(e: PointerEvent) {
    e.preventDefault();
    const target = (e.target as Element).closest("[data-i]");
    let i = target ? Number(target.getAttribute("data-i")) : -1;
    if (i < 0) {
      const [x, y] = local(e);
      const next = addPoint(points, x, y);
      if (next === points) return; // too close to a point, or the limit is reached
      i = next.findIndex((p) => p[0] === x);
      onchange(next);
    }
    selected = dragging = i;
    svg.setPointerCapture(e.pointerId);
  }

  function move(e: PointerEvent) {
    if (dragging < 0) return;
    const [x, y] = local(e);
    onchange(movePoint(points, dragging, x, y));
  }

  function up() {
    dragging = -1;
  }

  function remove(i: number) {
    if (i < 0 || i >= points.length) return;
    onchange(removePoint(points, i));
    selected = -1;
  }

  function key(e: KeyboardEvent, i: number) {
    const step = e.shiftKey ? 0.05 : 0.01;
    const [x, y] = points[i];
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [x - step, y],
      ArrowRight: [x + step, y],
      ArrowUp: [x, y + step],
      ArrowDown: [x, y - step],
    };
    if (e.key in moves) onchange(movePoint(points, i, ...moves[e.key]));
    else if (e.key === "Delete" || e.key === "Backspace") remove(i);
    else return;
    e.preventDefault();
  }
</script>

<div class="editor">
  <svg
    bind:this={svg}
    viewBox="0 0 {SIZE} {SIZE}"
    role="group"
    aria-label="{title}. Tap empty space to add a point; drag points to reshape."
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={up}
  >
    <rect class="bg" x="0.5" y="0.5" width={SIZE - 1} height={SIZE - 1} rx="10" />
    {#each [0.25, 0.5, 0.75] as g (g)}
      <path class="grid" d="M{toPx(g, 0)[0]} {toPx(0, 0)[1]}V{toPx(0, 1)[1]}M{toPx(0, 0)[0]} {toPx(0, g)[1]}H{toPx(1, 0)[0]}" />
    {/each}
    <path class="linear" d="M{toPx(0, 0).join(' ')}L{toPx(1, 1).join(' ')}" />
    <path class="curve" d={curvePath(spec, SIZE, PAD, 96)} />
    {#if live !== null && liveY !== null}
      <circle class="live" cx={toPx(live, liveY)[0]} cy={toPx(live, liveY)[1]} r="5" />
    {/if}
    <circle class="end" cx={toPx(0, 0)[0]} cy={toPx(0, 0)[1]} r="4" />
    <circle class="end" cx={toPx(1, 1)[0]} cy={toPx(1, 1)[1]} r="4" />
    {#each points as [x, y], i (i)}
      {@const [cx, cy] = toPx(x, y)}
      <g data-i={i}>
        <circle class="hit" {cx} {cy} r="16" />
        <circle
          class="point"
          class:selected={selected === i}
          {cx}
          {cy}
          r="7"
          tabindex="0"
          role="button"
          aria-label="Point at {pct(x)}% {axis}, {pct(y)}% response. Arrow keys move it; Delete removes it."
          onfocus={() => (selected = i)}
          onkeydown={(e) => key(e, i)}
          ondblclick={() => remove(i)}
        />
      </g>
    {/each}
  </svg>
  <p class="axes" aria-hidden="true">Across: how hard you press. Up: how the brush responds.</p>
  <button class="remove" disabled={selected < 0 || selected >= points.length} onclick={() => remove(selected)}>
    Remove point
  </button>
</div>

<style>
  .editor {
    display: grid;
    gap: 6px;
  }
  svg {
    width: 100%;
    aspect-ratio: 1;
    touch-action: none;
    cursor: crosshair;
  }
  .bg {
    fill: var(--paper);
    stroke: var(--rule);
  }
  path {
    fill: none;
    stroke-linecap: round;
  }
  .grid {
    stroke: var(--rule);
    stroke-width: 0.8;
  }
  .linear {
    stroke: var(--slate);
    stroke-opacity: 0.5;
    stroke-dasharray: 3 4;
  }
  .curve {
    stroke: var(--strata);
    stroke-width: 2.4;
  }
  .end {
    fill: var(--strata);
  }
  .hit {
    fill: transparent;
    cursor: grab;
  }
  .point {
    fill: var(--surface);
    stroke: var(--strata);
    stroke-width: 2.4;
    cursor: grab;
  }
  .point.selected {
    fill: var(--strata);
  }
  .point:focus-visible {
    outline: none;
    stroke: var(--graphite);
    stroke-width: 3;
  }
  .live {
    fill: var(--graphite);
    opacity: 0.8;
    pointer-events: none;
  }
  .axes {
    margin: 0;
    text-align: center;
    font-size: 12px;
    color: var(--slate);
  }
  .remove {
    min-height: 44px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--surface);
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .remove:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .remove:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
