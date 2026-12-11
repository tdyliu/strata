<script lang="ts">
  import type { BrushLibrary } from "$lib/brush/library.svelte";
  import type { ColorStore } from "$lib/color.svelte";
  import { brushTool, type EngineState, type InkEngine } from "$lib/ink/engine";
  import BrushSample from "./BrushSample.svelte";
  import { arcValue, segmentAt, segmentCentre } from "./wheel";

  let {
    engine,
    s,
    brushes,
    colors,
    x,
    y,
    pinned = false,
    keyboard = false,
    zoom = 1,
    corner = "bottom-right",
    sizeRange,
    oneraser,
    onmore,
    onclose,
  }: {
    engine: InkEngine;
    s: EngineState;
    brushes: BrushLibrary;
    colors: ColorStore;
    /** Where it was opened, in window pixels; ignored when pinned. */
    x: number;
    y: number;
    pinned?: boolean;
    /** Opened from the keyboard: show the focus ring at once. */
    keyboard?: boolean;
    /** The interface scale this wheel is drawn at. */
    zoom?: number;
    corner?: "bottom-right" | "bottom-left" | "top-right";
    sizeRange: { min: number; max: number };
    oneraser: () => void;
    onmore: () => void;
    onclose: () => void;
  } = $props();

  const D = 248, C = D / 2;
  const INNER = 40, OUTER = 92, BAND = 110;
  const PI = Math.PI;
  // Outer band quarters: size on the left (bottom to top), opacity on the right (bottom to top).
  const SIZE_ARC = [(3 * PI) / 4 + 0.1, (5 * PI) / 4 - 0.1] as const;
  const OPACITY_ARC = [PI / 4 - 0.1, -PI / 4 + 0.1] as const;

  let root: HTMLDivElement;
  let hot = $state<number | null>(null);
  let armed = false;

  // CSS lengths here are in the interface's scaled units; x and y are window pixels.
  const left = $derived(Math.min(Math.max(8, x / zoom - C), innerWidth / zoom - D - 8));
  const top = $derived(Math.min(Math.max(8, y / zoom - C), innerHeight / zoom - D - 8));

  /** Ring: quick slots 1–6, then eraser and lasso. */
  const ring = $derived([
    ...Array.from({ length: 6 }, (_, i) => {
      const b = brushes.find(brushes.quick[i]);
      return { key: `slot-${i}`, label: b ? b.def.name : `Quick slot ${i + 1} (empty)`, brush: b, on: !!b && brushes.active === b.id && brushTool(s.tool) };
    }),
    { key: "eraser", label: "Eraser", brush: undefined, on: !!brushes.def?.eraser && brushTool(s.tool) },
    { key: "lasso", label: "Lasso", brush: undefined, on: s.tool === "lasso" },
  ]);

  function choose(i: number) {
    const r = ring[i];
    if (r.key === "eraser") oneraser();
    else if (r.key === "lasso") engine.set({ tool: s.tool === "lasso" ? "pen" : "lasso" });
    else if (r.brush) {
      engine.set({ tool: "pen" });
      brushes.active = r.brush.id;
    } else return;
    if (!pinned) onclose();
  }

  // ---- arcs ----
  const polar = (a: number, r: number) => [C + Math.cos(a) * r, C + Math.sin(a) * r] as const;
  function arcPath(from: number, to: number, r: number) {
    const [x0, y0] = polar(from, r), [x1, y1] = polar(to, r);
    return `M${x0} ${y0} A${r} ${r} 0 0 ${to > from ? 1 : 0} ${x1} ${y1}`;
  }
  const sizeT = $derived((s.size - sizeRange.min) / (sizeRange.max - sizeRange.min || 1));
  const opacityT = $derived((s.opacity - 0.05) / 0.95);
  const along = (arc: readonly [number, number], t: number) => arc[0] + (arc[1] - arc[0]) * t;

  function setArc(which: "size" | "opacity", t: number) {
    t = Math.min(1, Math.max(0, t));
    if (which === "size") engine.set({ size: Math.round((sizeRange.min + t * (sizeRange.max - sizeRange.min)) * 2) / 2 });
    else engine.set({ opacity: 0.05 + t * 0.95 });
  }
  function arcDown(e: PointerEvent, which: "size" | "opacity") {
    const el = e.currentTarget as SVGElement;
    el.setPointerCapture?.(e.pointerId);
    const arc = which === "size" ? SIZE_ARC : OPACITY_ARC;
    const at = (ev: PointerEvent) => {
      const r = root.getBoundingClientRect();
      const k = r.width / D; // pinned wheels are scaled
      const t = arcValue((ev.clientX - r.left) / k - C, (ev.clientY - r.top) / k - C, arc[0], arc[1]);
      if (t !== null) setArc(which, t);
    };
    at(e);
    const up = () => {
      el.removeEventListener("pointermove", at);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", at);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  function arcKey(e: KeyboardEvent, which: "size" | "opacity") {
    const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    setArc(which, (which === "size" ? sizeT : opacityT) + d * (e.shiftKey ? 0.1 : 0.02));
  }

  // Recent colours along the bottom, left to right, then "more".
  const recent = $derived(colors.recents.slice(0, 5));
  const chipAngle = (i: number, n: number) => (3 * PI) / 4 - 0.16 - (i * (PI / 2 - 0.32)) / Math.max(1, n - 1);

  function hover(e: PointerEvent) {
    const r = root.getBoundingClientRect();
    const k = r.width / D;
    hot = segmentAt((e.clientX - r.left) / k - C, (e.clientY - r.top) / k - C, INNER, OUTER, 8);
  }

  // Opened from the keyboard or not, focus lands on the active tool so arrows and Tab work at once.
  $effect(() => {
    if (pinned) return;
    (root.querySelector<HTMLElement>(".seg[aria-pressed='true']") ?? root.querySelector<HTMLElement>(".seg:not(:disabled)"))?.focus({ preventScroll: true, focusVisible: keyboard } as FocusOptions);
  });

  $effect(() => {
    if (pinned) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onclose();
    // A press anywhere else (pen-down on the page included) closes it.
    const onDown = (e: PointerEvent) => !root.contains(e.target as Node) && onclose();
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onDown, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onDown, true);
    };
  });

  const wedge = (i: number) => {
    const a0 = -PI / 2 + ((i - 0.5) * 2 * PI) / 8 + 0.02, a1 = a0 + (2 * PI) / 8 - 0.04;
    const [ox0, oy0] = polar(a0, OUTER), [ox1, oy1] = polar(a1, OUTER), [ix1, iy1] = polar(a1, INNER), [ix0, iy0] = polar(a0, INNER);
    return `M${ox0} ${oy0} A${OUTER} ${OUTER} 0 0 1 ${ox1} ${oy1} L${ix1} ${iy1} A${INNER} ${INNER} 0 0 0 ${ix0} ${iy0} Z`;
  };
</script>

<div
  bind:this={root}
  class="wheel {pinned ? `pinned ${corner}` : ''}"
  style:left={pinned ? undefined : `${left}px`}
  style:top={pinned ? undefined : `${top}px`}
  role={pinned ? "toolbar" : "dialog"}
  tabindex="-1"
  aria-label="Tool wheel"
  onpointermove={hover}
  onpointerleave={() => (hot = null)}
>
  <svg class="face" viewBox="0 0 {D} {D}" width={D} height={D}>
    <circle class="disc" cx={C} cy={C} r={C - 1} />
    {#each ring as r, i (r.key)}
      <path class="wedge" class:hot={hot === i} class:on={r.on} d={wedge(i)} />
    {/each}

    <!-- Size (left) and opacity (right): tracks, fills, knobs, and fat invisible hit paths. -->
    {#each [["size", SIZE_ARC, sizeT], ["opacity", OPACITY_ARC, opacityT]] as const as [which, arc, t] (which)}
      <path class="track" d={arcPath(arc[0], arc[1], BAND)} />
      {#if t > 0.005}<path class="fill" d={arcPath(arc[0], along(arc, t), BAND)} />{/if}
      <circle class="knob" cx={polar(along(arc, t), BAND)[0]} cy={polar(along(arc, t), BAND)[1]} r="8" />
      <path
        class="hit"
        d={arcPath(arc[0], arc[1], BAND)}
        role="slider"
        tabindex="0"
        aria-label={which === "size" ? "Brush size" : "Opacity"}
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={Math.round(t * 100)}
        aria-valuetext={which === "size" ? `${s.size}` : `${Math.round(s.opacity * 100)}%`}
        onpointerdown={(e) => arcDown(e, which)}
        onkeydown={(e) => arcKey(e, which)}
      ><title>{which === "size" ? "Size" : "Opacity"}</title></path>
    {/each}
  </svg>

  {#each ring as r, i (r.key)}
    {@const [px, py] = segmentCentre(i, 8, (INNER + OUTER) / 2)}
    <button
      class="seg"
      style:left="{C + px}px"
      style:top="{C + py}px"
      aria-pressed={r.on}
      aria-label={r.label}
      title={r.label}
      disabled={r.key.startsWith("slot") && !r.brush}
      onclick={() => choose(i)}
    >
      {#if r.brush}
        <BrushSample def={r.brush.def} color={s.color} size={s.size} pressure={s.pressure} width={40} />
      {:else if r.key === "eraser"}
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M9 19 3.7 13.7a1.5 1.5 0 0 1 0-2.1l7.6-7.6a1.5 1.5 0 0 1 2.1 0l5.3 5.3a1.5 1.5 0 0 1 0 2.1L11 19Zm-2.5-8.5 7 7M9 19h11" /></svg>
      {:else if r.key === "lasso"}
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 5c-5 0-8 2.2-8 5s3 5 8 5 8-2.2 8-5-3-5-8-5Z" stroke-dasharray="3 2.5" /><path d="M8 14.5c-1 1.5-1 3 .5 4.5" /></svg>
      {/if}
    </button>
  {/each}

  <!-- The active brush at the heart; tapping it closes the wheel. -->
  {#if brushes.def}
    <!-- Only a press that starts here closes: the lift of the finger that opened the wheel also clicks here. -->
    <button
      class="centre"
      aria-label="Close the tool wheel"
      title={brushes.def.name}
      onpointerdown={() => (armed = true)}
      onkeydown={(e) => (e.key === "Enter" || e.key === " ") && (armed = true)}
      onclick={() => armed && onclose()}
    >
      <BrushSample def={brushes.def} color={s.color} size={s.size} pressure={s.pressure} width={56} />
    </button>
  {/if}

  <button class="mini" style:left="{polar(-PI / 2 - 0.32, BAND)[0]}px" style:top="{polar(-PI / 2 - 0.32, BAND)[1]}px" aria-label="Undo" disabled={!s.canUndo} onclick={() => engine.undo()}>
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9 14 4 9l5-5 M4 9h10a6 6 0 0 1 0 12h-3" /></svg>
  </button>
  <button class="mini" style:left="{polar(-PI / 2 + 0.32, BAND)[0]}px" style:top="{polar(-PI / 2 + 0.32, BAND)[1]}px" aria-label="Redo" disabled={!s.canRedo} onclick={() => engine.redo()}>
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="m15 14 5-5-5-5 M20 9H10a6 6 0 0 0 0 12h3" /></svg>
  </button>

  {#each [...recent, "more"] as c, i (c)}
    {@const [px, py] = polar(chipAngle(i, recent.length + 1), BAND)}
    {#if c === "more"}
      <button class="chip more" style:left="{px}px" style:top="{py}px" style:--ink={s.color} aria-label="More colours" onclick={onmore}></button>
    {:else}
      <button class="chip" style:left="{px}px" style:top="{py}px" style:--ink={c} aria-pressed={c === s.color} aria-label="Colour {c}" onclick={() => engine.set({ color: c })}></button>
    {/if}
  {/each}
</div>

<style>
  .wheel {
    position: fixed;
    z-index: 20;
    width: 248px;
    height: 248px;
    animation: open 120ms ease-out;
    touch-action: none;
  }
  @keyframes open {
    from {
      scale: 0.85;
      opacity: 0;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .wheel {
      animation: none;
    }
  }
  .pinned {
    scale: 0.7;
    animation: none;
  }
  .pinned.bottom-right {
    right: max(4px, env(safe-area-inset-right));
    bottom: calc(max(12px, env(safe-area-inset-bottom)) + 28px);
    transform-origin: bottom right;
  }
  .pinned.bottom-left {
    left: max(4px, env(safe-area-inset-left));
    bottom: calc(max(12px, env(safe-area-inset-bottom)) + 28px);
    transform-origin: bottom left;
  }
  .pinned.top-right {
    right: max(4px, env(safe-area-inset-right));
    top: calc(max(12px, env(safe-area-inset-top)) + 48px);
    transform-origin: top right;
  }
  .face {
    position: absolute;
    inset: 0;
    filter: drop-shadow(0 6px 18px rgb(var(--shade-rgb) / 0.18));
  }
  .disc {
    fill: var(--film); /* nearly opaque: ink below mustn't compete with the samples */
    stroke: var(--rule);
  }
  .wedge {
    fill: transparent;
    transition: fill 80ms;
  }
  .wedge.hot {
    fill: color-mix(in srgb, var(--surface) 70%, transparent);
  }
  .wedge.on {
    fill: var(--surface);
    stroke: var(--strata);
    stroke-width: 2;
  }
  .track,
  .fill {
    fill: none;
    stroke-width: 6;
    stroke-linecap: round;
  }
  .track {
    stroke: var(--rule);
  }
  .fill {
    stroke: var(--strata);
  }
  .knob {
    fill: var(--surface);
    stroke: var(--strata);
    stroke-width: 2;
    pointer-events: none;
  }
  .hit {
    fill: none;
    stroke: transparent;
    stroke-width: 28;
    stroke-linecap: round;
    pointer-events: stroke;
    cursor: pointer;
  }
  .hit:focus-visible {
    outline: none;
    stroke: rgb(var(--strata-rgb) / 0.25);
  }

  button {
    position: absolute;
    translate: -50% -50%;
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  button:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .seg {
    width: 48px;
    height: 44px;
    border-radius: 12px;
  }
  .centre {
    left: 124px;
    top: 124px;
    width: 72px;
    height: 72px;
    border-radius: 50%;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--rule);
  }
  .mini {
    position: absolute;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--rule);
  }
  .chip {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--ink);
    box-shadow: 0 0 0 2px var(--paper), 0 0 0 3px var(--rule);
  }
  .chip[aria-pressed="true"] {
    box-shadow: 0 0 0 2px var(--paper), 0 0 0 4px var(--strata);
  }
  .chip::after,
  .mini::after {
    content: "";
    position: absolute;
    inset: -7px;
  }
  .chip.more {
    background: conic-gradient(#e04040, #e0c040, #40c060, #40a0e0, #8050d0, #e04040);
  }
  .chip.more::before {
    content: "";
    position: absolute;
    inset: 5px;
    border-radius: 50%;
    background: var(--ink);
  }
  svg path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .face path.wedge {
    stroke: none;
  }
  .face path.wedge.on {
    stroke: var(--strata);
  }
</style>
