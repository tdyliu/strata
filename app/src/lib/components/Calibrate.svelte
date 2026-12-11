<script lang="ts">
  import { MIN_SAMPLES, calibrate, type CalibrationSamples, type Pt } from "$lib/ink/pressure";
  import { curvePath } from "./plot";

  let { onuse, oncancel }: { onuse: (points: Pt[]) => void; oncancel: () => void } = $props();

  const STEPS = [
    { key: "normal", title: "Everyday writing", ask: "Write a line or two the way you usually do." },
    { key: "hard", title: "Firm writing", ask: "Now write pressing firmly, as hard as still feels comfortable." },
    { key: "soft", title: "Light writing", ask: "Now write lightly, as softly as still feels comfortable." },
  ] as const;

  let step = $state(0);
  let samples: CalibrationSamples = { soft: [], normal: [], hard: [] };
  let count = $state(0);
  let notPen = $state(false);
  let result: { points: Pt[] } | { error: string } | null = $state(null);
  let pad: HTMLCanvasElement | undefined = $state();
  let current: number[] | null = null;
  let last: [number, number] | null = null;

  const key = $derived(STEPS[Math.min(step, 2)].key);

  function ctx() {
    const c = pad!;
    const dpr = devicePixelRatio || 1;
    if (c.width !== Math.round(c.clientWidth * dpr)) {
      c.width = Math.round(c.clientWidth * dpr);
      c.height = Math.round(c.clientHeight * dpr);
    }
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return g;
  }

  function clearPad() {
    if (!pad) return;
    const g = ctx();
    g.clearRect(0, 0, pad.clientWidth, pad.clientHeight);
  }

  function down(e: PointerEvent) {
    e.preventDefault();
    notPen = e.pointerType !== "pen";
    if (notPen) return;
    current = [];
    try {
      pad!.setPointerCapture(e.pointerId);
    } catch {
      // pointer already gone (or synthetic); recording still works without capture
    }
    samples[key].push(current);
    last = null;
  }

  function move(e: PointerEvent) {
    if (!current) return;
    const g = ctx();
    const r = pad!.getBoundingClientRect();
    g.strokeStyle = "#22282A";
    g.lineCap = "round";
    const list = e.getCoalescedEvents?.();
    for (const ce of list?.length ? list : [e]) {
      const pt: [number, number] = [ce.clientX - r.left, ce.clientY - r.top];
      current.push(ce.pressure);
      if (last) {
        g.lineWidth = 0.6 + ce.pressure * 5;
        g.beginPath();
        g.moveTo(...last);
        g.lineTo(...pt);
        g.stroke();
      }
      last = pt;
    }
    count = samples[key].reduce((n, s) => n + Math.max(0, s.length - 10), 0);
  }

  function up() {
    current = null;
  }

  function retake() {
    samples[key] = [];
    count = 0;
    clearPad();
  }

  function next() {
    if (step < 2) {
      step++;
      count = 0;
      clearPad();
    } else {
      step = 3;
      result = calibrate(samples);
    }
  }

  function restart() {
    samples = { soft: [], normal: [], hard: [] };
    step = 0;
    count = 0;
    result = null;
  }
</script>

<div class="calibrate">
  {#if step < 3}
    <h3>{STEPS[step].title} <span class="of">({step + 1} of 3)</span></h3>
    <p>{STEPS[step].ask}</p>
    <canvas
      bind:this={pad}
      class="pad"
      aria-label="Writing area for {STEPS[step].title.toLowerCase()}"
      onpointerdown={down}
      onpointermove={move}
      onpointerup={up}
      onpointercancel={up}
    ></canvas>
    <div class="meter" role="progressbar" aria-label="Writing collected" aria-valuemin="0" aria-valuemax={MIN_SAMPLES * 2} aria-valuenow={Math.min(count, MIN_SAMPLES * 2)}>
      <span style:width="{Math.min(100, (count / (MIN_SAMPLES * 2)) * 100)}%"></span>
    </div>
    {#if notPen}<p class="note" role="status">Use your pen here; touch and mouse don't report pressure.</p>{/if}
    <div class="row">
      <button onclick={oncancel}>Cancel</button>
      <button onclick={retake} disabled={count === 0}>Clear</button>
      <button class="primary" onclick={next} disabled={count < MIN_SAMPLES * 2}>{step < 2 ? "Next" : "Make curve"}</button>
    </div>
  {:else if result && "points" in result}
    <h3>Your curve</h3>
    <svg viewBox="0 0 132 132" class="preview" aria-hidden="true">
      <rect x="0.5" y="0.5" width="131" height="131" rx="8" />
      <path class="curve" d={curvePath({ kind: "points", points: result.points }, 132, 8)} />
    </svg>
    <p>Light, everyday and firm writing now land at 30%, 60% and 92%. You can fine-tune the points afterwards.</p>
    <div class="row">
      <button onclick={restart}>Start over</button>
      <button class="primary" onclick={() => result && "points" in result && onuse(result.points)}>Use this curve</button>
    </div>
  {:else if result}
    <h3>Couldn't make a curve</h3>
    <p role="alert">{result.error}</p>
    <div class="row">
      <button onclick={oncancel}>Cancel</button>
      <button class="primary" onclick={restart}>Start over</button>
    </div>
  {/if}
</div>

<style>
  .calibrate {
    display: grid;
    gap: 10px;
  }
  h3 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
  }
  .of {
    font-weight: 400;
    color: var(--slate);
  }
  p {
    margin: 0;
    font-size: 12px;
    line-height: 1.45;
    color: var(--slate);
  }
  .note {
    color: var(--graphite);
  }
  .pad {
    width: 100%;
    height: 150px;
    border-radius: 10px;
    border: 1px solid var(--rule);
    background: var(--paper);
    touch-action: none;
  }
  .meter {
    height: 4px;
    border-radius: 2px;
    background: var(--rule);
    overflow: hidden;
  }
  .meter span {
    display: block;
    height: 100%;
    background: var(--strata);
  }
  .preview {
    width: 132px;
    height: 132px;
    justify-self: center;
  }
  .preview rect {
    fill: var(--paper);
    stroke: var(--rule);
  }
  .curve {
    fill: none;
    stroke: var(--strata);
    stroke-width: 2.4;
  }
  .row {
    display: flex;
    gap: 6px;
  }
  .row button {
    flex: 1;
    min-height: 44px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: var(--surface);
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .row .primary {
    background: var(--strata);
    border-color: var(--strata);
    color: var(--on-strata);
  }
  .row button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .row button:focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
</style>
