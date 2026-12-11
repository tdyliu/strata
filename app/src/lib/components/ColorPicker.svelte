<script lang="ts">
  import { untrack } from "svelte";
  import { hexToRgb, hslToRgb, palettes, parseHex, rgbToHex, rgbToHsl, type ColorStore, type HSL } from "$lib/color.svelte";

  let { color, colors, onpick, onclose }: { color: string; colors: ColorStore; onpick: (hex: string) => void; onclose: () => void } = $props();

  // Hue survives greys (where the hex alone can't say it).
  let hsl = $state<HSL>(untrack(() => rgbToHsl(hexToRgb(color) ?? [0, 0, 0])));
  let mode = $state<"hsl" | "rgb" | "hex">("hsl");
  let hexText = $state(untrack(() => color));
  let target = $state<string | null>(null); // user palette that "Add colour" fills

  const HSL_FIELDS = [["H", 359], ["S", 100], ["L", 100]] as const;
  const RGB_FIELDS = [["R", 255], ["G", 255], ["B", 255]] as const;
  const hex = $derived(rgbToHex(hslToRgb(hsl)));
  const rgb = $derived(hslToRgb(hsl));
  const all = $derived([...palettes(), ...colors.user]);

  // Follow outside changes (a rail swatch) without fighting our own.
  $effect(() => {
    if (color !== untrack(() => hex)) {
      hsl = rgbToHsl(hexToRgb(color) ?? [0, 0, 0]);
      hexText = color;
    }
  });

  function setHsl(next: HSL) {
    hsl = next;
    hexText = rgbToHex(hslToRgb(next));
    onpick(hexText);
  }
  function setHex(h: string) {
    hsl = rgbToHsl(hexToRgb(h)!);
    hexText = h;
    onpick(h);
  }

  function drag(e: PointerEvent, fn: (fx: number, fy: number) => void) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture?.(e.pointerId);
    const at = (ev: PointerEvent) => {
      const r = el.getBoundingClientRect();
      fn(Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)));
    };
    at(e);
    const move = (ev: PointerEvent) => at(ev);
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  function nudge(e: KeyboardEvent, i: 0 | 1 | 2, max: number, axis: "x" | "y" = "x") {
    const step = e.shiftKey ? 10 : 1;
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: axis === "y" ? 1 : 0, ArrowDown: axis === "y" ? -1 : 0 }[e.key];
    if (!d) return;
    e.preventDefault();
    const next = [...hsl] as HSL;
    next[i] = Math.min(max, Math.max(0, next[i] + d * step));
    setHsl(next);
  }

  $effect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onclose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
</script>

<div class="panel" role="dialog" aria-label="Colour">
  <!-- Saturation across, lightness down, at the current hue. -->
  <div
    class="square"
    style:--hue={hsl[0]}
    role="slider"
    tabindex="0"
    aria-label="Saturation and lightness"
    aria-valuetext="saturation {Math.round(hsl[1])}%, lightness {Math.round(hsl[2])}%"
    aria-valuenow={Math.round(hsl[1])}
    onpointerdown={(e) => drag(e, (fx, fy) => setHsl([hsl[0], fx * 100, (1 - fy) * 100]))}
    onkeydown={(e) => (e.key === "ArrowUp" || e.key === "ArrowDown" ? nudge(e, 2, 100, "y") : nudge(e, 1, 100))}
  >
    <span class="knob" style:left="{hsl[1]}%" style:top="{100 - hsl[2]}%" style:background={hex}></span>
  </div>
  <div
    class="hue"
    role="slider"
    tabindex="0"
    aria-label="Hue"
    aria-valuemin="0"
    aria-valuemax="360"
    aria-valuenow={Math.round(hsl[0])}
    onpointerdown={(e) => drag(e, (fx) => setHsl([fx * 359, hsl[1], hsl[2]]))}
    onkeydown={(e) => nudge(e, 0, 359)}
  >
    <span class="knob" style:left="{(hsl[0] / 359) * 100}%" style:background="hsl({hsl[0]} 100% 50%)"></span>
  </div>

  <div class="fields">
    <div class="modes" role="tablist" aria-label="Colour values">
      {#each [["hsl", "HSL"], ["rgb", "RGB"], ["hex", "Hex"]] as const as [m, label] (m)}
        <button role="tab" aria-selected={mode === m} onclick={() => (mode = m)}>{label}</button>
      {/each}
    </div>
    <div class="values">
      {#if mode === "hex"}
        <label class="wide">
          <span>Hex</span>
          <input
            value={hexText}
            spellcheck="false"
            aria-invalid={!parseHex(hexText)}
            oninput={(e) => {
              hexText = e.currentTarget.value;
              const h = parseHex(hexText);
              if (h) setHex(h);
            }}
          />
        </label>
      {:else}
        {#each mode === "hsl" ? HSL_FIELDS : RGB_FIELDS as [name, max], i (name)}
          <label>
            <span>{name}</span>
            <input
              type="number"
              min="0"
              {max}
              value={Math.round(mode === "hsl" ? hsl[i] : rgb[i])}
              onchange={(e) => {
                const v = Math.min(max, Math.max(0, +e.currentTarget.value || 0));
                if (mode === "hsl") setHsl(hsl.map((x, j) => (j === i ? v : x)) as HSL);
                else setHex(rgbToHex(rgb.map((x, j) => (j === i ? v : x)) as [number, number, number]));
              }}
            />
          </label>
        {/each}
      {/if}
    </div>
  </div>

  {#if colors.recents.length}
    <section aria-label="Recent colours">
      <h3>Recent</h3>
      <div class="chips">
        {#each colors.recents as c (c)}
          <button class="chip" style:--ink={c} aria-pressed={c === hex} aria-label={c} title={c} onclick={() => setHex(c)}></button>
        {/each}
      </div>
    </section>
  {/if}

  {#each all as p (p.id)}
    {@const mine = colors.user.some((u) => u.id === p.id)}
    <section aria-label={p.name}>
      <h3>
        {#if mine}
          <input class="pname" value={p.name} aria-label="Palette name" onchange={(e) => colors.renamePalette(p.id, e.currentTarget.value.trim() || p.name)} />
        {:else}
          {p.name}
        {/if}
      </h3>
      <div class="chips">
        {#each p.colors as c (c)}
          <span class="chip-wrap">
            <button class="chip" style:--ink={c} aria-pressed={c === hex} aria-label={c} title={c} onclick={() => setHex(c)}></button>
            {#if mine && target === p.id}
              <button class="drop" aria-label="Remove {c} from {p.name}" onclick={() => colors.removeColor(p.id, c)}>×</button>
            {/if}
          </span>
        {/each}
        {#if mine}
          <button class="add" aria-label="Add the current colour to {p.name}" title="Add the current colour" onclick={() => colors.addColor(p.id, hex)}>+</button>
          <button class="edit" aria-pressed={target === p.id} onclick={() => (target = target === p.id ? null : p.id)}>{target === p.id ? "Done" : "Edit"}</button>
        {/if}
      </div>
    </section>
  {/each}

  <div class="actions">
    <button
      onclick={() => {
        const id = colors.addPalette(`Palette ${colors.user.length + 1}`);
        colors.addColor(id, hex);
      }}>New palette</button
    >
    {#if target}
      <button onclick={() => (colors.deletePalette(target!), (target = null))}>Delete palette</button>
    {/if}
  </div>
</div>

<style>
  .panel {
    position: fixed;
    left: var(--beside-left);
    right: var(--beside-right);
    top: var(--beside-top);
    bottom: var(--beside-bottom);
    translate: var(--beside-shift);
    width: 288px;
    max-height: var(--beside-max);
    overflow-y: auto;
    box-sizing: border-box;
    padding: 12px;
    display: grid;
    gap: 10px;
    border-radius: 16px;
    background: var(--film);
    backdrop-filter: blur(14px);
    border: 1px solid var(--rule);
    box-shadow: var(--shadow);
  }
  button,
  input {
    font: inherit;
    color: inherit;
  }
  button {
    cursor: pointer;
    border: 0;
    background: transparent;
  }
  :focus-visible {
    outline: 2px solid var(--strata);
    outline-offset: 2px;
  }
  .square {
    position: relative;
    height: 160px;
    border-radius: 10px;
    background:
      linear-gradient(to bottom, #fff, transparent 50%, transparent 50%, #000),
      linear-gradient(to right, hsl(var(--hue) 0% 50%), hsl(var(--hue) 100% 50%));
    touch-action: none;
    cursor: crosshair;
  }
  .hue {
    position: relative;
    height: 20px;
    border-radius: 10px;
    background: linear-gradient(to right, #f00, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00);
    touch-action: none;
  }
  .knob {
    position: absolute;
    width: 18px;
    height: 18px;
    translate: -50% -50%;
    border-radius: 50%;
    border: 2px solid var(--surface);
    box-shadow: 0 0 0 1px rgb(0 0 0 / 0.35);
    pointer-events: none;
  }
  .hue .knob {
    top: 50%;
  }

  .fields {
    display: grid;
    gap: 6px;
  }
  .modes {
    display: flex;
    gap: 2px;
  }
  .modes button {
    min-height: 32px;
    padding: 0 10px;
    border-radius: 8px;
    color: var(--slate);
  }
  .modes button[aria-selected="true"] {
    color: inherit;
    box-shadow: inset 0 -2px 0 var(--strata);
  }
  .values {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 6px;
  }
  .values label {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: 4px;
    font-size: 13px;
    color: var(--slate);
  }
  .values .wide {
    grid-column: 1 / -1;
  }
  .values input {
    min-width: 0;
    height: 36px;
    padding: 0 6px;
    border: 1px solid var(--rule);
    border-radius: 8px;
    background: var(--surface);
    font-variant-numeric: tabular-nums;
  }
  .values input[aria-invalid="true"] {
    border-color: var(--danger);
  }

  section {
    display: grid;
    gap: 4px;
  }
  h3 {
    margin: 0;
    font-size: 12px;
    font-weight: 500;
    color: var(--slate);
  }
  .pname {
    width: 100%;
    border: 0;
    border-bottom: 1px dashed var(--rule);
    background: transparent;
    font-size: 12px;
    color: var(--slate);
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    align-items: center;
  }
  .chip-wrap {
    position: relative;
  }
  .chip {
    width: 36px;
    height: 36px;
    border-radius: 50%;
    background: var(--ink);
    box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.15);
  }
  .chip[aria-pressed="true"] {
    box-shadow: 0 0 0 2px var(--paper), 0 0 0 4px var(--strata);
  }
  .drop {
    position: absolute;
    right: -6px;
    top: -6px;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--paper);
    box-shadow: var(--shadow);
    font-size: 13px;
    line-height: 1;
  }
  .add,
  .edit {
    min-width: 36px;
    height: 36px;
    padding: 0 8px;
    border-radius: 18px;
    color: var(--slate);
    box-shadow: inset 0 0 0 1px var(--rule);
  }
  .actions {
    display: flex;
    gap: 4px;
    padding-top: 8px;
    border-top: 1px solid var(--rule);
  }
  .actions button {
    min-height: 40px;
    padding: 0 12px;
    border-radius: 10px;
    background: var(--rule);
  }
</style>
