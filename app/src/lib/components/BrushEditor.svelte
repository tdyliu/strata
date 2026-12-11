<script lang="ts">
  import type { BrushDef, Dyn, Input } from "$lib/brush/def";
  import { importBrushImage } from "$lib/brush/image";
  import type { BrushLibrary } from "$lib/brush/library.svelte";
  import { exportPack } from "$lib/brush/pack";
  import { native } from "$lib/doc/io";
  import { compile, type PressureSpec, type Pt } from "$lib/ink/pressure";
  import CurveEditor from "./CurveEditor.svelte";
  import ScratchPad from "./ScratchPad.svelte";
  import { precise } from "./precise";

  let {
    lib,
    id,
    color,
    pressure,
    onclose,
  }: { lib: BrushLibrary; id: string; color: string; pressure: PressureSpec; onclose: () => void } = $props();

  const brush = $derived(lib.find(id));
  const def = $derived(brush?.def);
  let error = $state("");
  let curveOpen = $state<keyof BrushDef["dynamics"] | null>(null);

  /** Changes a copy and writes it back; the library debounces the save. */
  function edit(fn: (d: BrushDef) => void) {
    if (!def) return;
    const d = $state.snapshot(def) as BrushDef;
    fn(d);
    lib.update(id, d);
  }

  const DYN: [keyof BrushDef["dynamics"], string][] = [
    ["size", "Size"],
    ["opacity", "Opacity"],
    ["flow", "Flow"],
    ["hue", "Hue shift"],
  ];
  const INPUTS: [Input, string][] = [
    ["none", "Nothing"],
    ["pressure", "Pressure"],
    ["tilt", "Tilt"],
    ["velocity", "Speed"],
  ];
  /** A curve as editable points; an exponential curve is sampled at the quarters. */
  const pointsOf = (c: PressureSpec): Pt[] =>
    c.kind === "points" ? c.points : [0.25, 0.5, 0.75].map((x) => [x, compile(c)(x)] as Pt);

  async function pick(e: Event, kind: "tip" | "grain") {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    error = "";
    try {
      const sha = await importBrushImage(file, kind);
      edit((d) => (d[kind].image = sha));
    } catch (err) {
      error = `That image could not be used (${err instanceof Error ? err.message : err}). Try a PNG or JPEG.`;
    }
  }

  const fmt = (v: number) => (Math.abs(v) >= 10 ? v.toFixed(0) : v.toFixed(2).replace(/\.?0+$/, "") || "0");
</script>

{#snippet range(label: string, value: number, min: number, max: number, step: number, set: (d: BrushDef, v: number) => void)}
  <label class="row">
    <span>{label}</span>
    <input type="range" use:precise aria-label={label} {min} {max} {step} {value} oninput={(e) => edit((d) => set(d, +e.currentTarget.value))} />
    <output>{fmt(value)}</output>
  </label>
{/snippet}

{#snippet choice(label: string, value: string, opts: [string, string][], set: (d: BrushDef, v: string) => void)}
  <label class="row">
    <span>{label}</span>
    <select aria-label={label} {value} onchange={(e) => edit((d) => set(d, e.currentTarget.value))}>
      {#each opts as [v, name] (v)}<option value={v}>{name}</option>{/each}
    </select>
  </label>
{/snippet}

{#if def && brush}
  <div class="panel" role="dialog" aria-label="Edit brush">
    <header>
      <input class="name" aria-label="Brush name" value={def.name} onchange={(e) => edit((d) => (d.name = e.currentTarget.value.slice(0, 80) || "Brush"))} />
      <button class="close" aria-label="Close editor" onclick={onclose}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
      </button>
    </header>

    <ScratchPad {def} {color} {pressure} />

    <div class="body">
      <details open>
        <summary>Tip</summary>
        <div class="row">
          <span>Shape</span>
          <span class="buttons">
            {#if def.tip.image}
              <button onclick={() => edit((d) => (d.tip.image = null))}>Use round tip</button>
            {/if}
            <label class="file">Import image<input type="file" accept="image/png,image/jpeg,image/webp" onchange={(e) => pick(e, "tip")} /></label>
          </span>
        </div>
        {@render range("Hardness", def.tip.hardness, 0, 1, 0.01, (d, v) => (d.tip.hardness = v))}
        {@render range("Roundness", def.tip.roundness, 0.05, 1, 0.01, (d, v) => (d.tip.roundness = v))}
        {@render choice("Angle", def.angle.mode, [["fixed", "Fixed"], ["follow", "Follows the stroke"], ["tilt", "Follows pen tilt"]], (d, v) => (d.angle.mode = v as BrushDef["angle"]["mode"]))}
        {@render range("Angle offset", def.angle.deg, -180, 180, 1, (d, v) => (d.angle.deg = v))}
        {@render range("Tilt widening", def.tiltWiden, 0, 2, 0.05, (d, v) => (d.tiltWiden = v))}
      </details>

      <details>
        <summary>Grain</summary>
        <div class="row">
          <span>Texture</span>
          <span class="buttons">
            {#if def.grain.image}
              <button onclick={() => edit((d) => (d.grain.image = null))}>Use noise</button>
            {/if}
            <label class="file">Import image<input type="file" accept="image/png,image/jpeg,image/webp" onchange={(e) => pick(e, "grain")} /></label>
          </span>
        </div>
        {@render choice("Grain moves", def.grain.mode, [["moving", "With the paper"], ["stamped", "With each dab"]], (d, v) => (d.grain.mode = v as BrushDef["grain"]["mode"]))}
        {@render range("Grain strength", def.grain.strength, 0, 1, 0.01, (d, v) => (d.grain.strength = v))}
        {@render range("Grain scale", def.grain.scale, 0.05, 20, 0.05, (d, v) => (d.grain.scale = v))}
      </details>

      <details>
        <summary>Stroke</summary>
        {@render range("Spacing", def.spacing, 0.02, 4, 0.01, (d, v) => (d.spacing = v))}
        {@render range("Scatter", def.scatter, 0, 4, 0.01, (d, v) => (d.scatter = v))}
        {@render range("Size jitter", def.jitter.size, 0, 1, 0.01, (d, v) => (d.jitter.size = v))}
        {@render range("Opacity jitter", def.jitter.opacity, 0, 1, 0.01, (d, v) => (d.jitter.opacity = v))}
        {@render range("Hue jitter", def.jitter.hue, 0, 1, 0.01, (d, v) => (d.jitter.hue = v))}
        {@render range("Angle jitter", def.jitter.angle, 0, 1, 0.01, (d, v) => (d.jitter.angle = v))}
      </details>

      <details>
        <summary>Dynamics</summary>
        {#each DYN as [key, label] (key)}
          {@const dy: Dyn = def.dynamics[key]}
          <div class="dyn">
            {@render choice(`${label} follows`, dy.input, INPUTS, (d, v) => (d.dynamics[key].input = v as Input))}
            {#if dy.input !== "none"}
              {@render range(`${label} at least`, dy.min, 0, 1, 0.01, (d, v) => (d.dynamics[key].min = v))}
              <button class="link" aria-expanded={curveOpen === key} onclick={() => (curveOpen = curveOpen === key ? null : key)}>
                {curveOpen === key ? "Hide curve" : "Edit curve"}
              </button>
              {#if curveOpen === key}
                <CurveEditor
                  title="{label} curve"
                  axis={INPUTS.find(([v]) => v === dy.input)?.[1].toLowerCase() ?? "input"}
                  points={pointsOf(dy.curve)}
                  onchange={(points) => edit((d) => (d.dynamics[key].curve = { kind: "points", points }))}
                />
              {/if}
            {/if}
          </div>
        {/each}
      </details>

      <details>
        <summary>Smoothing and taper</summary>
        {@render range("Streamline", def.stabilizer.streamline, 0, 1, 0.01, (d, v) => (d.stabilizer.streamline = v))}
        {@render range("Lag", def.stabilizer.lag, 0, 50, 0.5, (d, v) => (d.stabilizer.lag = v))}
        {@render range("Taper in", def.taper.in, 0, 200, 1, (d, v) => (d.taper.in = v))}
        {@render range("Taper out", def.taper.out, 0, 200, 1, (d, v) => (d.taper.out = v))}
      </details>

      <details>
        <summary>Size and opacity</summary>
        {@render range("Smallest size", def.size.min, 0.1, 200, 0.1, (d, v) => {
          d.size.min = v;
          d.size.max = Math.max(d.size.max, v);
          d.size.default = Math.max(d.size.default, v);
        })}
        {@render range("Largest size", def.size.max, 0.1, 200, 0.1, (d, v) => {
          d.size.max = v;
          d.size.min = Math.min(d.size.min, v);
          d.size.default = Math.min(d.size.default, v);
        })}
        {@render range("Default size", def.size.default, def.size.min, def.size.max, 0.1, (d, v) => (d.size.default = v))}
        {@render range("Opacity", def.opacity, 0, 1, 0.01, (d, v) => (d.opacity = v))}
        {@render range("Flow", def.flow, 0, 1, 0.01, (d, v) => (d.flow = v))}
        <label class="row">
          <span>Build up</span>
          <input type="checkbox" checked={def.buildup} onchange={(e) => edit((d) => (d.buildup = e.currentTarget.checked))} />
        </label>
        {@render choice("Blend", def.blend, [["normal", "Normal"], ["multiply", "Multiply"]], (d, v) => (d.blend = v as BrushDef["blend"]))}
      </details>
    </div>

    {#if error}<p class="error" role="alert">{error}</p>{/if}

    <footer>
      <button onclick={() => lib.duplicate(id)}>Duplicate</button>
      {#if brush.base}
        <button onclick={() => lib.reset(id)}>Reset</button>
      {/if}
      {#if native}
        <button
          onclick={() => {
            const set = lib.sets.find((s) => s.brushes.some((b) => b.id === id));
            if (set) exportPack(lib, [set.id], [id]).catch((e) => (error = `Export failed: ${e}`));
          }}>Export</button
        >
      {/if}
    </footer>
  </div>
{/if}

<style>
  .panel {
    position: fixed;
    right: max(12px, env(safe-area-inset-right));
    top: calc(max(12px, env(safe-area-inset-top)) + 56px);
    bottom: calc(max(12px, env(safe-area-inset-bottom)) + 52px);
    width: min(340px, calc(var(--vw, 100vw) - 120px));
    box-sizing: border-box;
    padding: 10px;
    display: grid;
    grid-template-rows: auto auto minmax(0, 1fr) auto auto;
    gap: 8px;
    border-radius: 16px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
    font-size: 14px;
  }
  header {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .name {
    flex: 1;
    min-width: 0;
    min-height: 40px;
    padding: 0 10px;
    border: 1px solid transparent;
    border-radius: 10px;
    background: transparent;
    font: inherit;
    font-size: 16px;
    font-weight: 600;
    color: inherit;
  }
  .name:hover,
  .name:focus {
    border-color: var(--rule);
    background: var(--surface);
  }
  button,
  .file {
    font: inherit;
    color: inherit;
    cursor: pointer;
    border: 0;
    border-radius: 10px;
    background: var(--rule);
    min-height: 36px;
    padding: 0 12px;
    display: inline-grid;
    place-items: center;
  }
  .close {
    width: 44px;
    height: 44px;
    padding: 0;
    background: transparent;
  }
  .close path {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
  }
  .link {
    justify-self: start;
    background: transparent;
    color: var(--strata);
    padding: 0 4px;
  }
  .file input {
    position: absolute;
    width: 1px;
    height: 1px;
    opacity: 0;
  }
  .file:focus-within,
  :is(button, input, select, summary):focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }

  .body {
    overflow-y: auto;
    display: grid;
    align-content: start;
    gap: 2px;
  }
  details {
    border-top: 1px solid var(--rule);
  }
  summary {
    min-height: 40px;
    display: flex;
    align-items: center;
    font-weight: 600;
    cursor: pointer;
    border-radius: 8px;
  }
  .row {
    display: grid;
    grid-template-columns: 7.5em 1fr 3em;
    align-items: center;
    gap: 8px;
    min-height: 36px;
  }
  .row output {
    text-align: right;
    font-variant-numeric: tabular-nums;
    color: var(--slate);
  }
  .row select {
    grid-column: 2 / 4;
    min-height: 34px;
    font: inherit;
    border-radius: 8px;
    border: 1px solid var(--rule);
    background: var(--surface);
    color: inherit;
  }
  .row input[type="range"] {
    width: 100%;
    accent-color: var(--strata);
  }
  .row input[type="checkbox"] {
    justify-self: start;
    width: 20px;
    height: 20px;
    accent-color: var(--strata);
  }
  .buttons {
    grid-column: 2 / 4;
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
  }
  .dyn {
    display: grid;
    gap: 2px;
    padding-bottom: 6px;
  }
  .error {
    margin: 0;
    color: var(--danger);
  }
  footer {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
  }
</style>
