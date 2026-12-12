<script lang="ts">
  import {
    DEFAULT_PRESSURE,
    PRESSURE_K_RANGE,
    compile,
    sampleExp,
    type PressureSpec,
    type Pt,
  } from "$lib/ink/pressure";
  import { untrack } from "svelte";
  import Calibrate from "./Calibrate.svelte";
  import { precise } from "./precise";
  import CurveEditor from "./CurveEditor.svelte";
  import { curvePath, plotFrame } from "./plot";

  let {
    spec,
    onchange,
    listen,
    inline = false,
  }: {
    spec: PressureSpec;
    onchange: (spec: PressureSpec) => void;
    /** Subscribe to raw pen pressure while the panel is open (null unsubscribes). */
    listen: (fn: ((p: number) => void) | null) => void;
    /** Laid out in place (in Settings): always open, no toggle button. */
    inline?: boolean;
  } = $props();

  const DEFAULT_K = DEFAULT_PRESSURE.kind === "exp" ? DEFAULT_PRESSURE.k : 2;
  let open = $state(untrack(() => inline));
  let calibrating = $state(false);
  let live: number | null = $state(null);
  /** Remember the simple setting so switching modes back and forth doesn't lose it. */
  const initial = untrack(() => spec); // seed only; later changes arrive through setK/setPoints
  let lastK = $state(initial.kind === "exp" ? initial.k : DEFAULT_K);
  let lastPoints: Pt[] | null = initial.kind === "points" ? initial.points : null;

  const plot = plotFrame(132, 8);
  const liveAt = $derived(live === null ? null : plot.toPx(live, compile(spec)(live)));

  const describe = (k: number) =>
    k === 0 ? "Linear" : `${k > 0 ? "Softer" : "Firmer"}, ${Math.abs(k)} of ${PRESSURE_K_RANGE[1]}`;

  function setK(k: number) {
    lastK = k;
    onchange({ kind: "exp", k });
  }
  function setPoints(points: Pt[]) {
    lastPoints = points;
    onchange({ kind: "points", points });
  }
  function mode(m: "exp" | "points") {
    if (m === spec.kind) return;
    calibrating = false;
    if (m === "exp") setK(lastK);
    else setPoints(lastPoints ?? sampleExp(lastK));
  }

  $effect(() => {
    if (!open) return;
    let frame = 0;
    let fade = 0;
    listen((p) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => (live = p));
      clearTimeout(fade);
      fade = window.setTimeout(() => (live = null), 600);
    });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !calibrating && (open = false);
    window.addEventListener("keydown", onKey);
    return () => {
      listen(null);
      cancelAnimationFrame(frame);
      clearTimeout(fade);
      live = null;
      window.removeEventListener("keydown", onKey);
    };
  });
</script>

<!-- The panel stays open while drawing on the page (the live dot follows the pen); any other tap closes it. -->
<svelte:window onpointerdown={(e) => open && !inline && !calibrating && !(e.target as Element).closest?.(".pressure, canvas") && (open = false)} />

<div class="pressure" class:inline>
  {#if !inline}
  <button
    class="tool"
    aria-label="Pressure response"
    aria-expanded={open}
    aria-controls="pressure-panel"
    title="Pressure response"
    onclick={() => (open = !open)}
  >
    <svg viewBox="0 0 26 26" width="26" height="26" aria-hidden="true">
      <path class="frame" d="M3 3v20h20" />
      <path d={curvePath(spec, 26, 3, 24)} />
    </svg>
  </button>
  {/if}

  {#if open}
    <section id="pressure-panel" class="panel" aria-label="Pressure response">
      {#if !inline}<h2>Pressure response</h2>{/if}
      <div class="modes" role="group" aria-label="Editing mode">
        <button aria-pressed={spec.kind === "exp"} onclick={() => mode("exp")}>Simple</button>
        <button aria-pressed={spec.kind === "points"} onclick={() => mode("points")}>Custom</button>
      </div>

      {#if calibrating}
        <Calibrate
          oncancel={() => (calibrating = false)}
          onuse={(points) => {
            setPoints(points);
            calibrating = false;
          }}
        />
      {:else if spec.kind === "exp"}
        <svg class="plot" viewBox="0 0 132 132" aria-hidden="true">
          <rect x="0.5" y="0.5" width="131" height="131" rx="8" />
          <path class="linear" d="M8 124L124 8" />
          <path class="curve" d={curvePath(spec, 132, 8)} />
          {#if liveAt}<circle class="live" cx={liveAt[0]} cy={liveAt[1]} r="4.5" />{/if}
        </svg>
        <input
          type="range"
          use:precise
          min={PRESSURE_K_RANGE[0]}
          max={PRESSURE_K_RANGE[1]}
          step="0.25"
          value={spec.k}
          aria-label="Pressure response"
          aria-valuetext={describe(spec.k)}
          oninput={(e) => setK(+e.currentTarget.value)}
        />
        <div class="ends" aria-hidden="true"><span>Firmer</span><span>Softer</span></div>
        <p>Softer reaches full width and darkness with a lighter hand. Try it on the page while this stays open.</p>
        <div class="row">
          <button class="wide" onclick={() => (calibrating = true)}>Set from my writing</button>
          <button class="wide" disabled={spec.k === DEFAULT_K} onclick={() => setK(DEFAULT_K)}>Reset</button>
        </div>
      {:else}
        <CurveEditor points={spec.points} {live} onchange={setPoints} />
        <p>Tap empty space to add a point, drag to reshape, double-tap a point to remove it. The dot shows your pen as you draw.</p>
        <div class="row">
          <button class="wide" onclick={() => (calibrating = true)}>Set from my writing</button>
          <button class="wide" onclick={() => setPoints(sampleExp(DEFAULT_K))}>Reset</button>
        </div>
      {/if}
    </section>
  {/if}
</div>

<style>
  .pressure {
    display: grid;
    justify-items: center;
    padding-top: 10px;
    border-top: 1px solid var(--rule);
  }
  .tool {
    width: 48px;
    height: 44px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: 12px;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }
  .tool[aria-expanded="true"] {
    background: var(--surface);
    box-shadow: inset 0 0 0 2px var(--strata);
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
  }
  .frame {
    stroke: var(--slate);
    stroke-width: 1.2;
  }

  /* Non-modal: sits beside the rail and leaves the page drawable. */
  .panel {
    position: fixed;
    left: var(--beside-left);
    right: var(--beside-right);
    translate: var(--beside-shift);
    top: var(--beside-top);
    bottom: var(--beside-bottom);
    width: 264px;
    max-height: var(--beside-max);
    overflow-y: auto;
    box-sizing: border-box;
    padding: 14px;
    display: grid;
    gap: 10px;
    border-radius: 16px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
  }
  /* In Settings: part of the page, not a floating panel. */
  .inline {
    padding-top: 0;
    border-top: 0;
    justify-items: stretch;
  }
  .inline .panel {
    position: static;
    translate: none;
    width: auto;
    max-height: none;
    padding: 4px 6px;
    background: none;
    backdrop-filter: none;
    border: 0;
    box-shadow: none;
  }
  h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 500;
  }
  .modes {
    display: flex;
    padding: 3px;
    border-radius: 12px;
    background: var(--rule);
  }
  .modes button {
    flex: 1;
    min-height: 38px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    font: inherit;
    color: var(--slate);
    cursor: pointer;
  }
  .modes button[aria-pressed="true"] {
    background: var(--surface);
    color: var(--graphite);
    font-weight: 500;
  }
  .plot {
    width: 132px;
    height: 132px;
    justify-self: center;
  }
  .plot rect {
    fill: var(--paper);
    stroke: var(--rule);
  }
  .linear {
    stroke: var(--slate);
    stroke-opacity: 0.5;
    stroke-dasharray: 3 4;
    stroke-width: 1.2;
  }
  .curve {
    stroke: var(--strata);
    stroke-width: 2.4;
  }
  .live {
    fill: var(--graphite);
    opacity: 0.8;
  }
  input {
    width: 100%;
    height: 44px;
    margin: 0;
    accent-color: var(--strata);
  }
  .ends {
    display: flex;
    justify-content: space-between;
    margin-top: -10px;
    font-size: 12px;
    color: var(--slate);
  }
  p {
    margin: 0;
    font-size: 12px;
    line-height: 1.45;
    color: var(--slate);
  }
  .row {
    display: flex;
    gap: 6px;
  }
  .wide {
    flex: 1;
    min-height: 44px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--surface);
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .wide:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
