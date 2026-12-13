<script lang="ts">
  import type { BrushLibrary } from "$lib/brush/library.svelte";
  import { hexToRgb, hslToRgb, palettes, rgbToHex, rgbToHsl, type ColorStore } from "$lib/color.svelte";
  import { brushTool, type EngineState, type InkEngine } from "$lib/ink/engine";
  import BrushSample from "./BrushSample.svelte";
  import BrushIcon from "./BrushIcon.svelte";
  import { brushKind, kindColor } from "$lib/brush/kind";
  import { scale } from "svelte/transition";
  import { cubicOut } from "svelte/easing";
  import { arcValue, segmentAt, segmentCentre } from "./wheel";
  import { scrub } from "./precise";
  import { sizeLabel, snapSize } from "$lib/brush/units";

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
    ink,
    onPage = (c: string) => c,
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
    /** The ink as the size dot shows it (readable on the toolbar). */
    ink: string;
    /** Ink as the page shows it. */
    onPage?: (c: string) => string;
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
  /** Tools (brushes, size, opacity) or colours (hue ring, palette, shades). */
  let mode = $state<"tools" | "colors">("tools");
  /** Brush previews keep this size while a slider is dragged: redrawing seven of them per step made it stutter. */
  let frozen = $state<number | null>(null);
  /** The slider being dragged: a live dot shows its size or opacity over the heart. */
  let dragging = $state<"size" | "opacity" | null>(null);
  const reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const previewSize = $derived(frozen ?? s.size);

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

  /** The quick slot whose replacements are listed beside the wheel. */
  let swapping = $state<number | null>(null);
  /** The list opens on whichever side of the wheel has room. */
  const swapRight = $derived(left + D + 216 <= innerWidth / zoom);
  const slotInk = (id: string) => {
    const b = brushes.find(id);
    return brushes.active === id ? s.color : (brushes.colors[id] ?? (b && kindColor(brushKind(b.def, b.base ?? undefined))) ?? s.color);
  };

  /** Puts `id` in slot `i` (trading places if it's already in another slot); it takes over the slot's ink. */
  function replace(i: number, id: string) {
    const old = brushes.quick[i];
    const ink = slotInk(old);
    const q = [...brushes.quick];
    const at = q.indexOf(id);
    if (at >= 0) q[at] = old;
    q[i] = id;
    brushes.quick = q;
    brushes.setColor(id, ink);
    brushes.active = id;
    engine.set({ tool: "pen", color: ink });
    swapping = null;
  }

  function choose(i: number) {
    const r = ring[i];
    // First tap picks the brush; tapping the picked brush again lists others to put in its slot.
    if (r.brush && r.on) swapping = swapping === i ? null : i;
    else swapping = null;
    if (r.key === "eraser") oneraser();
    else if (r.key === "lasso") engine.set({ tool: s.tool === "lasso" ? "pen" : "lasso" });
    else if (r.brush) {
      engine.set({ tool: "pen" });
      brushes.active = r.brush.id;
      return; // stays open: size, opacity and colour usually come next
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
    if (which === "size") engine.set({ size: snapSize(sizeRange.min + t * (sizeRange.max - sizeRange.min), sizeRange.min, sizeRange.max) });
    else engine.set({ opacity: Math.round((0.05 + t * 0.95) * 100) / 100 });
  }
  /** Off the arc's ends: the nearer end, so a drag past the end pins there instead of stopping short. */
  function nearestEnd(dx: number, dy: number, arc: readonly [number, number]) {
    const a = Math.atan2(dy, dx);
    const gap = (b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
    return gap(arc[0]) <= gap(arc[1]) ? 0 : 1;
  }
  function arcDown(e: PointerEvent, which: "size" | "opacity") {
    const el = e.currentTarget as SVGElement;
    el.setPointerCapture?.(e.pointerId);
    const arc = which === "size" ? SIZE_ARC : OPACITY_ARC;
    frozen = s.size;
    dragging = which;
    let last: PointerEvent | null = e, raf = 0;
    // The press jumps to where it lands; after that the knob follows the pointer's turn around the
    // wheel, more slowly the further it is off the arc (like the toolbar's sliders).
    let t: number | null = null, angle = 0;
    const sweep = arc[1] - arc[0];
    const apply = () => {
      raf = 0;
      if (!last) return;
      const r = root.getBoundingClientRect();
      const k = r.width / D; // pinned wheels are scaled
      const dx = (last.clientX - r.left) / k - C, dy = (last.clientY - r.top) / k - C;
      const a = Math.atan2(dy, dx);
      if (t === null) t = arcValue(dx, dy, arc[0], arc[1]) ?? nearestEnd(dx, dy, arc);
      else {
        const turn = Math.atan2(Math.sin(a - angle), Math.cos(a - angle)) * Math.sign(sweep);
        const off = Math.max(0, Math.abs(Math.hypot(dx, dy) - BAND) - 14);
        t = scrub(t, turn * BAND, off, Math.abs(sweep) * BAND, 0, 1);
      }
      angle = a;
      setArc(which, t);
    };
    // One update per frame, from the newest position.
    const at = (ev: PointerEvent) => {
      last = ev;
      raf ||= requestAnimationFrame(apply);
    };
    apply();
    const up = () => {
      cancelAnimationFrame(raf);
      apply();
      frozen = null;
      dragging = null;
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

  // ---- colour mode ----
  const HUES = 36;
  const HUE_R = (OUTER + BAND) / 2 + 4;
  const cur = $derived(rgbToHsl(hexToRgb(s.color) ?? [0, 0, 0]));
  /** Saturation and lightness a hue pick keeps (greys and near-black/white get a usable colour). */
  const keep = $derived(cur[1] < 15 || cur[2] < 12 || cur[2] > 92 ? [80, 48] : [cur[1], cur[2]]);
  const pal = $derived(colors.wheelPalette());
  const allPalettes = $derived([...palettes(), ...colors.user].filter((p) => p.colors.length));
  const shades = $derived([20, 35, 50, 65, 80].map((l) => rgbToHex(hslToRgb([cur[0], cur[1] < 15 ? 0 : Math.max(cur[1], 40), l]))));
  const hueAt = $derived(polar(-PI / 2 + (cur[0] * PI) / 180, HUE_R));
  function pick(hex: string) {
    engine.set({ color: hex });
  }
  function hueDown(e: PointerEvent) {
    const el = e.currentTarget as SVGElement;
    el.setPointerCapture?.(e.pointerId);
    const at = (ev: PointerEvent) => {
      const r = root.getBoundingClientRect();
      const k = r.width / D;
      const a = Math.atan2((ev.clientY - r.top) / k - C, (ev.clientX - r.left) / k - C);
      const hue = (((a + PI / 2) * 180) / PI + 360) % 360; // red at the top, clockwise
      pick(rgbToHex(hslToRgb([hue, keep[0], keep[1]])));
    };
    at(e);
    const up = () => {
      el.removeEventListener("pointermove", at);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      colors.pushRecent(s.color);
    };
    el.addEventListener("pointermove", at);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  function nextPalette() {
    const i = allPalettes.findIndex((p) => p.id === pal.id);
    colors.setWheel(allPalettes[(i + 1) % allPalettes.length].id);
  }
  const hueSeg = (i: number) => arcPath(-PI / 2 + (i * 2 * PI) / HUES - 0.01, -PI / 2 + ((i + 1) * 2 * PI) / HUES + 0.01, HUE_R);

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
  out:scale|global={{ start: 0.9, opacity: 0, duration: reduced || pinned ? 0 : 140, easing: cubicOut }}
  tabindex="-1"
  aria-label="Tool wheel"
  onpointermove={hover}
  onpointerleave={() => (hot = null)}
>
  {#if mode === "colors"}
  <svg class="face" viewBox="0 0 {D} {D}" width={D} height={D}>
    <circle class="disc" cx={C} cy={C} r={C - 1} />
    {#each Array.from({ length: HUES }, (_, i) => i) as i (i)}
      <path class="hue" d={hueSeg(i)} style:stroke="hsl({(i + 0.5) * (360 / HUES)} {keep[0]}% {keep[1]}%)" />
    {/each}
    <circle class="hue-knob" cx={hueAt[0]} cy={hueAt[1]} r="9" style:fill={s.color} />
    <path class="hit hue-hit" d={arcPath(-PI / 2, (3 * PI) / 2 - 0.001, HUE_R)} role="slider" tabindex="0" aria-label="Hue" aria-valuemin="0" aria-valuemax="360" aria-valuenow={Math.round(cur[0])} onpointerdown={hueDown}><title>Hue</title></path>
  </svg>
  {#each pal.colors.slice(0, 8) as c, i (c + i)}
    {@const [px, py] = segmentCentre(i, Math.min(8, pal.colors.length), (INNER + OUTER) / 2 - 4)}
    <button class="chip big" style:left="{C + px}px" style:top="{C + py}px" style:--ink={c} aria-pressed={c.toUpperCase() === s.color.toUpperCase()} aria-label="Colour {c}" onclick={() => (pick(c), colors.pushRecent(c))}></button>
  {/each}
  <button class="centre swatch" style:--ink={s.color} aria-label="Back to tools" title="Back to tools" onclick={() => (mode = "tools")}>
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
  </button>
  <button class="pal" style:left="{C}px" style:top="{C - BAND - 2}px" onclick={nextPalette} title="Next palette">{pal.name} ›</button>
  {#each [...shades, "more"] as c, i (c + i)}
    {@const [px, py] = polar(chipAngle(i, shades.length + 1), BAND + 4)}
    {#if c === "more"}
      <button class="chip more" style:left="{px}px" style:top="{py}px" style:--ink={s.color} aria-label="All colour options" onclick={onmore}></button>
    {:else}
      <button class="chip" style:left="{px}px" style:top="{py}px" style:--ink={c} aria-label="Shade {c}" onclick={() => pick(c)}></button>
    {/if}
  {/each}
  {:else}
  <svg class="face" viewBox="0 0 {D} {D}" width={D} height={D}>
    <circle class="disc" cx={C} cy={C} r={C - 1} />
    {#each ring as r, i (r.key)}
      <path class="wedge" class:hot={hot === i} class:on={r.on} d={wedge(i)} />
    {/each}

    <!-- Size (left) and opacity (right): tracks, fills, knobs, and fat invisible hit paths. -->
    {#each [["size", SIZE_ARC, sizeT], ["opacity", OPACITY_ARC, opacityT]] as const as [which, arc, t] (which)}
      <path class="track" d={arcPath(arc[0], arc[1], BAND)} />
      {#if t > 0.005}<path class="fill" d={arcPath(arc[0], along(arc, t), BAND)} />{/if}
      <!-- The knob carries its value: size in mm, opacity in percent. -->
      {@const [kx, ky] = polar(along(arc, t), BAND)}
      <rect class="knob" x={kx - 20} y={ky - 9} width="40" height="18" rx="9" />
      <text class="knob-value" x={kx} y={ky}>{which === "size" ? sizeLabel(s.size, false) : `${Math.round(s.opacity * 100)}%`}</text>
      <path
        class="hit"
        d={arcPath(arc[0], arc[1], BAND)}
        role="slider"
        tabindex="0"
        aria-label={which === "size" ? "Brush size" : "Opacity"}
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={Math.round(t * 100)}
        aria-valuetext={which === "size" ? sizeLabel(s.size) : `${Math.round(s.opacity * 100)}%`}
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
        {@const kind = brushKind(r.brush.def, r.brush.base ?? undefined)}
        <BrushIcon {kind} color={onPage(brushes.active === r.brush.id ? s.color : (brushes.colors[r.brush.id] ?? kindColor(kind) ?? s.color))} active={r.on} />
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
      <BrushSample def={brushes.def} color={s.color} size={previewSize} pressure={s.pressure} width={56} />
    </button>
  {/if}

  {#if swapping !== null}
    {@const current = brushes.quick[swapping]}
    <div class="swap" class:right={swapRight} role="listbox" aria-label="Replace {brushes.find(current)?.def.name ?? 'brush'} with" transition:scale={{ duration: reduced ? 0 : 140, start: 0.94, easing: cubicOut }}>
      {#each brushes.sets as set (set.id)}
        {#if brushes.sets.length > 1}<p class="set">{set.name}</p>{/if}
        {#each set.brushes.filter((b) => !b.def.eraser) as b (b.id)}
          {@const kind = brushKind(b.def, b.base ?? undefined)}
          <button role="option" aria-selected={b.id === current} onclick={() => replace(swapping!, b.id)}>
            <BrushIcon {kind} color={onPage(slotInk(current))} active={b.id === current} />
            <span>{b.def.name}</span>
          </button>
        {/each}
      {/each}
    </div>
  {/if}

  {#if dragging}
    <!-- Full-pressure width at the page's zoom, and the opacity, as they change. -->
    <span class="live" style:--d="{Math.min(Math.max(s.size * s.view.scale, 2), 64)}px" style:--ink={ink} style:--a={s.opacity} aria-hidden="true"></span>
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
      <button class="chip more" style:left="{px}px" style:top="{py}px" style:--ink={s.color} aria-label="Colours" onclick={() => (mode = "colors")}></button>
    {:else}
      <button class="chip" style:left="{px}px" style:top="{py}px" style:--ink={c} aria-pressed={c === s.color} aria-label="Colour {c}" onclick={() => engine.set({ color: c })}></button>
    {/if}
  {/each}
  {/if}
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
  .knob-value {
    fill: var(--graphite);
    font-size: 10px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    text-anchor: middle;
    dominant-baseline: central;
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
  .swap {
    position: absolute;
    top: 0;
    right: calc(100% + 8px);
    width: 208px;
    max-height: 248px;
    overflow-y: auto;
    padding: 4px;
    border-radius: 16px;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--rule), var(--shadow);
    transform-origin: right center;
  }
  .swap.right {
    right: auto;
    left: calc(100% + 8px);
    transform-origin: left center;
  }
  .swap .set {
    margin: 8px 8px 4px;
    font-size: 12px;
    color: var(--slate);
  }
  .swap button {
    position: static;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: 40px;
    padding: 0 8px;
    border-radius: 10px;
    text-align: left;
    translate: none;
  }
  .swap button[aria-selected="true"] {
    background: rgb(var(--shade-rgb) / 0.08);
  }
  .swap span {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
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
  .live {
    position: absolute;
    left: 124px;
    top: 124px;
    width: 72px;
    height: 72px;
    translate: -50% -50%;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--rule);
    pointer-events: none;
  }
  .live::before {
    content: "";
    width: var(--d);
    height: var(--d);
    border-radius: 50%;
    background: var(--ink);
    opacity: var(--a);
  }
  .face path.hue {
    stroke-width: 18;
    stroke-linecap: butt;
  }
  .face path.hue-hit {
    stroke-width: 30;
  }
  .hue-knob {
    stroke: var(--paper);
    stroke-width: 3;
  }
  .chip.big {
    width: 30px;
    height: 30px;
  }
  .centre.swatch {
    background: var(--ink);
    color: var(--paper);
    box-shadow: 0 0 0 3px var(--paper), 0 0 0 4px var(--rule);
  }
  .pal {
    position: absolute;
    translate: -50% -50%;
    padding: 2px 10px;
    border-radius: 999px;
    font-size: 12px;
    background: var(--surface);
    box-shadow: inset 0 0 0 1px var(--rule);
    white-space: nowrap;
  }
  .face path.wedge {
    stroke: none;
  }
  .face path.wedge.on {
    stroke: var(--strata);
  }
</style>
