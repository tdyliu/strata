<script lang="ts">
  import { DEFAULT_PRESSURE_K, PRESSURE_K_RANGE, pressureCurve } from "$lib/ink/brushes";

  let { k, onchange }: { k: number; onchange: (k: number) => void } = $props();
  let open = $state(false);

  /** SVG path of the curve in a size×size box, y up. */
  const path = (kk: number, size: number, pad = 0) => {
    const span = size - pad * 2;
    let d = "";
    for (let i = 0; i <= 32; i++) {
      const x = i / 32;
      d += `${i ? "L" : "M"}${(pad + x * span).toFixed(2)} ${(size - pad - pressureCurve(x, kk) * span).toFixed(2)}`;
    }
    return d;
  };
  const describe = (kk: number) =>
    kk === 0 ? "Linear" : `${kk > 0 ? "Softer" : "Firmer"}, ${Math.abs(kk)} of ${PRESSURE_K_RANGE[1]}`;

  $effect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && (open = false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
</script>

<div class="pressure">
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
      <path d={path(k, 26, 3)} />
    </svg>
  </button>

  {#if open}
    <section id="pressure-panel" class="panel" aria-label="Pressure response">
      <h2>Pressure response</h2>
      <svg class="plot" viewBox="0 0 132 132" aria-hidden="true">
        <rect x="0.5" y="0.5" width="131" height="131" rx="8" />
        <path class="linear" d="M8 124L124 8" />
        <path class="curve" d={path(k, 132, 8)} />
      </svg>
      <input
        type="range"
        min={PRESSURE_K_RANGE[0]}
        max={PRESSURE_K_RANGE[1]}
        step="0.25"
        value={k}
        aria-label="Pressure response"
        aria-valuetext={describe(k)}
        oninput={(e) => onchange(+e.currentTarget.value)}
      />
      <div class="ends" aria-hidden="true"><span>Firmer</span><span>Softer</span></div>
      <p>Softer reaches full width and darkness with a lighter hand. Try it on the page while this stays open.</p>
      <button class="reset" disabled={k === DEFAULT_PRESSURE_K} onclick={() => onchange(DEFAULT_PRESSURE_K)}>
        Reset to default
      </button>
    </section>
  {/if}
</div>

<style>
  .pressure {
    position: relative;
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
    background: #fff;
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

  .panel {
    position: absolute;
    left: calc(100% + 18px);
    bottom: 0;
    width: 220px;
    padding: 14px;
    display: grid;
    gap: 10px;
    border-radius: 16px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
  }
  h2 {
    margin: 0;
    font-size: 15px;
    font-weight: 600;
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
    stroke: var(--rule);
    stroke-dasharray: 3 4;
    stroke-width: 1.2;
  }
  .curve {
    stroke: var(--strata);
    stroke-width: 2.4;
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
  .reset {
    min-height: 44px;
    border: 1px solid var(--rule);
    border-radius: 12px;
    background: #fff;
    font: inherit;
    color: inherit;
    cursor: pointer;
  }
  .reset:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
